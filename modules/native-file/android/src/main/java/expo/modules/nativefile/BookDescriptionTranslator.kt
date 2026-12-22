package expo.modules.nativefile

import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import java.util.concurrent.TimeUnit

// Invoked only on explicit user action from the book description, on Dispatchers.IO.
internal object BookDescriptionTranslator {
    fun translate(text: String, target: String): String {
        val to = requireNotNull(TranslateLanguage.fromLanguageTag(target.replace('_', '-')))
        val identifier = LanguageIdentification.getClient()
        val from = try {
            val tag = Tasks.await(identifier.identifyLanguage(text), 20, TimeUnit.SECONDS)
            requireNotNull(TranslateLanguage.fromLanguageTag(tag))
        } finally {
            identifier.close()
        }
        if (from == to) return text
        val options = TranslatorOptions.Builder().setSourceLanguage(from).setTargetLanguage(to).build()
        val translator = Translation.getClient(options)
        try {
            val conditions = DownloadConditions.Builder().requireWifi().build()
            Tasks.await(translator.downloadModelIfNeeded(conditions), 120, TimeUnit.SECONDS)
            return text.lines().joinToString("\n") { line ->
                if (line.isBlank()) "" else {
                    val result = Tasks.await(translator.translate(line), 30, TimeUnit.SECONDS)
                    check(result.isNotBlank())
                    result
                }
            }
        } finally {
            translator.close()
        }
    }
}
