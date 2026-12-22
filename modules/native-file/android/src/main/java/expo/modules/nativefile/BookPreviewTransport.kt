package expo.modules.nativefile

import android.webkit.CookieManager
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

// Keep session headers, signed URLs and untrusted redirects out of plugin code.
internal object BookPreviewTransport {
    private const val ORIGIN = "https://z-lib.gd"
    private val endpoint = Regex("/eapi/(user/profile|book/(search|most-popular|[0-9]+/[a-zA-Z0-9]+(/file)?))")
    val client = OkHttpClient.Builder()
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

    fun request(path: String, fields: Map<String, String>, directory: File, transfer: BookTransfer? = null): String {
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
        val call = client.newCall(request.build())
        transfer?.watch(call)
        val data = call.execute().use { response ->
            checkStatus(response)
            val body = response.body ?: throw Failure("invalid")
            if (body.contentType()?.subtype != "json") throw Failure("challenge")
            try {
                JSONObject(body.string())
            } catch (_: org.json.JSONException) {
                // A malformed provider reply is not a transient network error.
                throw Failure("invalid")
            }
        }
        if (data.optInt("success") != 1) {
            val error = listOf(data.optString("error"), data.optString("message"))
                .joinToString(" ").lowercase()
            throw Failure(when {
                "limit" in error || "quota" in error -> "limit"
                "captcha" in error || "challenge" in error -> "challenge"
                "auth" in error || "login" in error || "log in" in error ||
                    "sign in" in error || "session expired" in error -> "auth"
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
                val job = transfer ?: BookTransfer(directory, java.util.UUID.randomUUID().toString()
                    .replace("-", "").repeat(2)) { _, _ -> }
                try {
                    directory.mkdirs()
                    job.download(url, ORIGIN)
                } finally {
                    if (transfer == null) job.clear()
                }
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
            408, 500, 502, 504 -> throw Failure("network")
            else -> throw Failure("unavailable")
        }
    }
}
