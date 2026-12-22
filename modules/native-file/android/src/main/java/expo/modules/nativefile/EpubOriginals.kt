package expo.modules.nativefile

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipFile

// Imported documents and source downloads use the same immutable, private store.
internal object EpubOriginals {
    class Invalid : IOException()

    fun save(input: InputStream, directory: File, fromDownload: Boolean): String {
        directory.mkdirs()
        val temp = File.createTempFile("book-", ".part", directory)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            java.security.DigestInputStream(input, digest).use { stream ->
                temp.outputStream().use { stream.copyTo(it) }
            }
            return publish(temp, directory, digest, fromDownload)
        } finally {
            temp.delete()
        }
    }

    fun publish(temp: File, directory: File, digest: MessageDigest, fromDownload: Boolean): String {
        val id = digest.digest().joinToString("") { "%02x".format(it) }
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

        val original = File(directory, "$id.epub")
        if (!original.exists() && !temp.renameTo(original) && !original.exists()) throw IOException()
        if (original.length() == 0L) throw IOException()
        return original.absolutePath
    }
}
