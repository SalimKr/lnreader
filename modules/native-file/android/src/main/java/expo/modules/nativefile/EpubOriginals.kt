package expo.modules.nativefile

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipFile

// Imported documents and source downloads use the same immutable, private store.
internal object EpubOriginals {
    class Invalid : IOException()

    fun save(input: InputStream, directory: File, fromDownload: Boolean, format: String = "epub"): String {
        directory.mkdirs()
        val temp = File.createTempFile("book-", ".part", directory)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            java.security.DigestInputStream(input, digest).use { stream ->
                temp.outputStream().use { stream.copyTo(it) }
            }
            return publish(temp, directory, digest, fromDownload, format)
        } finally {
            temp.delete()
        }
    }

    fun publish(temp: File, directory: File, digest: MessageDigest, fromDownload: Boolean, format: String = "epub"): String {
        val id = digest.digest().joinToString("") { "%02x".format(it) }
        when (format) {
            "epub" -> validateEpub(temp, directory, fromDownload)
            "pdf", "mobi", "azw3", "txt" -> validateDocument(temp, format)
            else -> throw Invalid()
        }
        val original = File(directory, "$id.$format")
        if (!original.exists() && !temp.renameTo(original) && !original.exists()) throw IOException()
        if (original.length() == 0L) throw IOException()
        return original.absolutePath
    }

    private fun validateDocument(temp: File, format: String) {
        java.io.RandomAccessFile(temp, "r").use { input ->
            val head = ByteArray(minOf(1024L, temp.length()).toInt())
            input.readFully(head)
            when (format) {
                "pdf" -> if (!String(head, Charsets.ISO_8859_1).contains("%PDF-")) throw Invalid()
                "mobi", "azw3" -> {
                    if (head.size < 86 || String(head, 60, 8, Charsets.US_ASCII) != "BOOKMOBI") throw Invalid()
                    input.seek(78)
                    val offset = input.readInt().toLong()
                    if (offset < 86 || offset + 40 > input.length()) throw Invalid()
                    input.seek(offset + 12)
                    if (input.readUnsignedShort() != 0) throw Invalid()
                    input.seek(offset + 16)
                    if (input.readInt() != 0x4d4f4249) throw Invalid()
                }
                "txt" -> {
                    val prefix = String(head, Charsets.UTF_8).trimStart('\uFEFF', ' ', '\t', '\r', '\n')
                    if (prefix.isEmpty() || head.any { it == 0.toByte() } ||
                        prefix.startsWith("<!doctype html", true) || prefix.startsWith("<html", true) ||
                        prefix.startsWith("%PDF-")) throw Invalid()
                }
            }
        }
    }

    private fun validateEpub(temp: File, directory: File, fromDownload: Boolean) {
        try {
            ZipFile(temp).use { zip ->
                if (zip.getEntry("META-INF/container.xml") == null) throw Invalid()
                // Older local EPUBs sometimes omit the optional-to-importer mimetype entry.
                if (fromDownload) {
                    val mime = zip.getEntry("mimetype") ?: throw Invalid()
                    if (mime.size != 20L || zip.getInputStream(mime).bufferedReader().use { it.readText() } !=
                        "application/epub+zip") throw Invalid()
                }
                var remaining = directory.usableSpace / 2
                for (entry in zip.entries()) {
                    if (entry.size < 0 || entry.size > remaining || entry.name.startsWith("/") ||
                        ".." in entry.name.replace('\\', '/').split('/')) throw Invalid()
                    remaining -= entry.size
                }
            }
        } catch (_: java.util.zip.ZipException) {
            throw Invalid()
        }

    }
}
