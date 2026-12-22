package expo.modules.nativefile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.PDPage
import com.tom_roush.pdfbox.text.PDFTextStripper
import java.io.File
import java.io.StringWriter
import kotlin.math.max

internal object PdfImport {
    // Write one page at a time. A long book must not cross the JS bridge in a single string.
    fun prepare(context: Context, file: File, output: File): Map<String, Any> {
        PDFBoxResourceLoader.init(context.applicationContext)
        val memory = MemoryUsageSetting.setupMixed(16L * 1024 * 1024).setTempDir(context.cacheDir)
        val images = mutableListOf<Int>()
        val metadata = PDDocument.load(file, memory).use { doc ->
            require(!doc.isEncrypted && doc.currentAccessPermission.canExtractContent())
            val count = doc.numberOfPages
            require(count > 0)
            val text = StringWriter()
            val stripper = object : PDFTextStripper() {
                override fun endPage(page: PDPage) {
                    super.endPage(page)
                    val body = text.toString().trim()
                    if (body.isNotBlank()) {
                        File(output, "page-${getCurrentPageNo()}.txt").writeText(body)
                    }
                    text.buffer.setLength(0)
                }
            }
            stripper.setSortByPosition(true)
            stripper.writeText(doc, text)
            for (page in 1..count) {
                if (!File(output, "page-$page.txt").isFile) images.add(page)
            }
            mapOf(
                "pages" to count,
                "title" to doc.documentInformation.title.orEmpty(),
                "author" to doc.documentInformation.author.orEmpty(),
                "images" to images
            )
        }
        // Release PDFBox and its scratch storage before allocating page bitmaps.
        if (images.isNotEmpty()) renderImages(file, output, images)
        return metadata
    }

    // Preserve image-only pages for offline reading. No OCR or network service.
    private fun renderImages(file: File, output: File, pages: List<Int>) {
        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val renderer = try {
            PdfRenderer(descriptor)
        } catch (error: Exception) {
            descriptor.close()
            throw error
        }
        renderer.use {
            for (number in pages) {
                renderer.openPage(number - 1).use { page ->
                    val scale = 1600f / max(page.width, page.height)
                    val bitmap = Bitmap.createBitmap(max(1, (page.width * scale).toInt()),
                        max(1, (page.height * scale).toInt()), Bitmap.Config.ARGB_8888)
                    try {
                        bitmap.eraseColor(Color.WHITE)
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        File(output, "page-$number.jpg").outputStream().use { stream ->
                            check(bitmap.compress(Bitmap.CompressFormat.JPEG, 88, stream))
                        }
                    } finally {
                        bitmap.recycle()
                    }
                }
            }
        }
    }
}
