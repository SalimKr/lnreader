package expo.modules.nativefile

import android.os.SystemClock
import android.webkit.CookieManager
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.Response

// A task persists its edition reference and a verified private file. Cookies and
// resolved download links stay in memory for the lifetime of one request.
internal class BookTransfer(
    private val directory: File,
    private val key: String,
    private val format: String = "epub",
    private val progress: (Long, Long) -> Unit,
) {
    companion object {
        private fun validate(url: HttpUrl) {
            if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty() ||
                url.port != 443) throw BookPreviewTransport.Failure("invalid")
        }

        fun catalog(address: String): Map<String, String> {
            var url = address.toHttpUrl()
            repeat(6) {
                validate(url)
                val request = Request.Builder().url(url)
                    .header("Accept", "application/opds+json, application/opds-publication+json, application/atom+xml, application/opensearchdescription+xml, application/xml, text/xml, application/json")
                    .build()
                BookPreviewTransport.client.newCall(request).execute().use { response ->
                    if (response.isRedirect) {
                        url = url.resolve(response.header("Location").orEmpty())
                            ?: throw BookPreviewTransport.Failure("invalid")
                    } else {
                        status(response)
                        val body = response.body ?: throw BookPreviewTransport.Failure("invalid")
                        return mapOf("url" to url.toString(), "body" to body.string())
                    }
                }
            }
            throw BookPreviewTransport.Failure("invalid")
        }

        private fun status(response: Response) {
            when (response.code) {
                200 -> return
                401 -> throw BookPreviewTransport.Failure("auth")
                403 -> throw BookPreviewTransport.Failure("challenge")
                429 -> throw BookPreviewTransport.Failure("limit")
                408, 500, 502, 504 -> throw IOException()
                else -> throw BookPreviewTransport.Failure("unavailable")
            }
        }
    }

    init { require(key.matches(Regex("[a-f0-9]{64}"))) }

    private val part = File(directory, "$key.partial")
    private val validator = File(directory, "$key.validator")
    @Volatile private var cancelled = false
    @Volatile private var current: Call? = null
    @Volatile var discard = false

    fun watch(call: Call) {
        current = call
        if (cancelled) call.cancel()
    }

    fun cancel() {
        cancelled = true
        current?.cancel()
    }

    fun clear() {
        validator.delete()
        part.delete()
    }

    private fun strongValidator(response: Response): String {
        val etag = response.header("ETag")
        if (etag != null) return if (etag.startsWith('"') && etag.endsWith('"')) etag else ""
        // RFC 9110 §§ 8.8.2.2, 13.1.5. Allow extra clock skew when relying on dates.
        val modified = response.headers.getDate("Last-Modified")?.time ?: return ""
        val date = response.headers.getDate("Date")?.time ?: return ""
        return if (date - modified >= 60_000L) response.header("Last-Modified").orEmpty() else ""
    }

    fun start(source: String, reference: String): String {
        directory.mkdirs()
        return when (source) {
            "z-library" -> {
                if (!reference.endsWith("/file")) throw BookPreviewTransport.Failure("invalid")
                BookPreviewTransport.request(reference, emptyMap(), directory, this)
            }
            "opds" -> download(reference.toHttpUrl(), null)
            else -> throw BookPreviewTransport.Failure("invalid")
        }
    }

    fun download(start: HttpUrl, cookieOrigin: String?): String {
        var url = start
        var allowResume = true
        repeat(8) {
            if (cancelled) throw IOException()
            validate(url)
            val request = Request.Builder().url(url).header("Accept-Encoding", "identity")
            if (cookieOrigin != null && url.host == cookieOrigin.toHttpUrl().host) {
                CookieManager.getInstance().getCookie(url.toString())?.let { request.header("Cookie", it) }
            }
            val offset = part.length()
            // Bind the validator to the resolved resource, never a redirect host.
            // Store only its digest, including query parameters, never a signed URL.
            val resource = MessageDigest.getInstance("SHA-256").digest(url.toString().toByteArray())
                .joinToString("") { "%02x".format(it) }
            val tag = if (allowResume && offset > 0 && validator.isFile) {
                validator.readText().takeIf { it.startsWith("$resource\n") }?.substringAfter('\n').orEmpty()
            } else ""
            if (tag.isNotEmpty()) {
                request.header("Range", "bytes=$offset-").header("If-Range", tag)
            }
            val call = BookPreviewTransport.client.newCall(request.build())
            watch(call)
            call.execute().use { response ->
                if (response.isRedirect) {
                    val next = response.header("Location") ?: throw BookPreviewTransport.Failure("invalid")
                    url = url.resolve(next) ?: throw BookPreviewTransport.Failure("invalid")
                    return@repeat
                }
                val currentValidator = strongValidator(response)
                val range = Regex("bytes ([0-9]+)-([0-9]+)/([0-9]+)")
                    .matchEntire(response.header("Content-Range").orEmpty())?.groupValues
                val append = response.code == 206 && tag.isNotEmpty() && tag == currentValidator &&
                    range != null && range[1].toLongOrNull() == offset &&
                    range[2].toLongOrNull()?.plus(1) == range[3].toLongOrNull()
                // Never append a new edition to an old prefix, or trust a server
                // returning an unrelated byte range. A normal 200 replaces it.
                if (!append && allowResume && (response.code == 206 || response.code == 416)) {
                    allowResume = false
                    clear()
                    return@repeat
                }
                if (!append) status(response)
                val body = response.body ?: throw BookPreviewTransport.Failure("invalid")
                if (body.contentType()?.type == "text" &&
                    (format != "txt" || body.contentType()?.subtype != "plain")) {
                    throw BookPreviewTransport.Failure("invalid")
                }
                val total = if (append) range!![3].toLong() else body.contentLength()
                if (!append) {
                    clear()
                    if (currentValidator.isNotEmpty()) validator.writeText("$resource\n$currentValidator")
                }
                var written = if (append) offset else 0L
                val buffer = ByteArray(65536)
                val digest = MessageDigest.getInstance("SHA-256")
                if (append) part.inputStream().use { prefix ->
                    while (true) {
                        if (cancelled) throw IOException()
                        val count = prefix.read(buffer)
                        if (count < 0) break
                        digest.update(buffer, 0, count)
                    }
                }
                var last = 0L
                FileOutputStream(part, append).use { file ->
                    val input = body.byteStream()
                    while (true) {
                        if (cancelled) throw IOException()
                        val count = input.read(buffer)
                        if (count < 0) break
                        file.write(buffer, 0, count)
                        digest.update(buffer, 0, count)
                        written += count
                        val now = SystemClock.elapsedRealtime()
                        if (now - last >= 500) {
                            progress(written, total)
                            last = now
                        }
                    }
                }
                if (cancelled || (total >= 0 && written != total)) throw IOException()
                try {
                    progress(written, written)
                    return EpubOriginals.publish(part, directory, digest, true, format)
                } catch (_: EpubOriginals.Invalid) {
                    throw BookPreviewTransport.Failure("invalid")
                } finally {
                    clear()
                }
            }
        }
        throw BookPreviewTransport.Failure("invalid")
    }
}
