package expo.modules.nativefile

import android.webkit.CookieManager
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.ZipFile
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

// Keep session headers, signed URLs and untrusted redirects out of plugin code.
internal object BookPreviewTransport {
    private const val ORIGIN = "https://z-lib.gd"
    private val endpoint = Regex("/eapi/(user/profile|book/(search|most-popular|[0-9]+/[a-zA-Z0-9]+(/file)?))")
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(40, TimeUnit.SECONDS)
        .dns(object : okhttp3.Dns {
            override fun lookup(hostname: String): List<InetAddress> =
                okhttp3.Dns.SYSTEM.lookup(hostname).also { ips ->
                    if (ips.any { ip ->
                            ip.isAnyLocalAddress || ip.isLoopbackAddress || ip.isLinkLocalAddress ||
                                ip.isSiteLocalAddress || ip.isMulticastAddress ||
                                (ip.address.size == 16 && (ip.address[0].toInt() and 254) == 252)
                        }) throw java.net.UnknownHostException()
                }
        })
        .build()

    class Failure(val reason: String) : IOException()

    fun request(path: String, fields: Map<String, String>, directory: File): String {
        require(endpoint.matches(path))
        require(fields.isEmpty() || path == "/eapi/book/search")
        val request = Request.Builder().url(ORIGIN + path)
            .header("Accept", "application/json").header("source", "android")
        val cookies = CookieManager.getInstance()
        cookies.flush()
        val cookie = cookies.getCookie(ORIGIN + path).orEmpty()
        if (cookie.isNotEmpty()) request.header("Cookie", cookie)
        for (part in cookie.split(';')) {
            val name = part.substringBefore('=').trim()
            if (name == "remix_userid" || name == "remix_userkey") {
                request.header(name.replace('_', '-'), part.substringAfter('='))
            }
        }
        if (fields.isNotEmpty()) {
            val form = FormBody.Builder()
            fields.forEach { (key, value) -> form.add(key, value) }
            request.post(form.build())
        }
        val data = client.newCall(request.build()).execute().use { response ->
            checkStatus(response)
            val body = response.body ?: throw Failure("invalid")
            if (body.contentType()?.subtype != "json") throw Failure("challenge")
            JSONObject(body.string())
        }
        if (data.optInt("success") != 1) {
            val error = data.optString("error").lowercase()
            throw Failure(when {
                "limit" in error || "quota" in error -> "limit"
                "auth" in error || "login" in error || "log in" in error -> "auth"
                else -> "unavailable"
            })
        }
        return when {
            path.endsWith("/profile") -> {
                if ((data.optJSONObject("user")?.optLong("id") ?: 0L) <= 0) throw Failure("auth")
                "{}"
            }
            path.endsWith("/file") -> {
                val link = listOf(data.optJSONObject("file")?.optString("downloadLink"),
                    data.optString("downloadLink"), data.optString("url"), data.optString("link"))
                    .firstOrNull { !it.isNullOrBlank() && it != "null" } ?: throw Failure("unavailable")
                val url = ORIGIN.toHttpUrl().resolve(link) ?: throw Failure("invalid")
                download(url, directory)
            }
            else -> data.toString()
        }
    }

    private fun checkStatus(response: Response) {
        when (response.code) {
            200 -> return
            401 -> throw Failure("auth")
            429 -> throw Failure("limit")
            403, 503, in 300..399 -> throw Failure("challenge")
            else -> throw Failure("unavailable")
        }
    }

    private fun download(start: HttpUrl, directory: File): String {
        var url = start
        repeat(6) {
            if (!url.isHttps || url.port != 443 || url.username.isNotEmpty() ||
                url.password.isNotEmpty()) throw Failure("invalid")
            // A CDN only receives its signed link. Never forward credentials between hosts.
            val request = Request.Builder().url(url)
            if (url.host == ORIGIN.toHttpUrl().host) {
                CookieManager.getInstance().getCookie(url.toString())?.let { request.header("Cookie", it) }
            }
            client.newCall(request.build()).execute().use { response ->
                if (response.isRedirect) {
                    val location = response.header("Location") ?: throw Failure("invalid")
                    url = url.resolve(location) ?: throw Failure("invalid")
                } else {
                    checkStatus(response)
                    val body = response.body ?: throw Failure("invalid")
                    if (body.contentType()?.type == "text") throw Failure("invalid")
                    return save(body.byteStream(), directory)
                }
            }
        }
        throw Failure("invalid")
    }

    private fun save(input: InputStream, directory: File): String {
        directory.mkdirs()
        val temp = File.createTempFile("book-", ".part", directory)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            java.security.DigestInputStream(input, digest).use { stream ->
                temp.outputStream().use { stream.copyTo(it) }
            }
            try {
                ZipFile(temp).use { zip ->
                    val mime = zip.getEntry("mimetype") ?: throw Failure("invalid")
                    if (mime.size != 20L || zip.getInputStream(mime).bufferedReader().use { it.readText() } !=
                        "application/epub+zip" || zip.getEntry("META-INF/container.xml") == null)
                        throw Failure("invalid")
                    var remaining = directory.usableSpace / 2
                    for (entry in zip.entries()) {
                        if (entry.size < 0 || entry.size > remaining || entry.name.startsWith("/") ||
                            ".." in entry.name.replace('\\', '/').split('/')) throw Failure("invalid")
                        remaining -= entry.size
                    }
                }
            } catch (_: java.util.zip.ZipException) {
                throw Failure("invalid")
            }
            val id = digest.digest().joinToString("") { "%02x".format(it) }
            val original = File(directory, "$id.epub")
            if (!original.exists() && !temp.renameTo(original)) throw IOException()
            return original.absolutePath
        } finally {
            temp.delete()
        }
    }
}
