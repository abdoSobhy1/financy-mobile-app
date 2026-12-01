package com.sobhy.financy

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID

class VoicePlayerModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private var mediaPlayer: MediaPlayer? = null
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var activePromise: Promise? = null
  private var tempAudioFile: File? = null

  override fun getName(): String = "VoicePlayerModule"

  private fun resolveActivePromise(value: Boolean) {
    val promise = activePromise
    activePromise = null
    try {
      promise?.resolve(value)
    } catch (_: Exception) {
      // Ignore already settled promises
    }
  }

  private fun cleanupTempFile() {
    try {
      tempAudioFile?.delete()
    } catch (_: Exception) {
      // Ignore delete error
    }
    tempAudioFile = null
  }

  private fun stopInternal() {
    try {
      mediaPlayer?.let { player ->
        if (player.isPlaying) {
          player.stop()
        }
        player.reset()
        player.release()
      }
    } catch (_: Exception) {
      // Ignore media player stop errors
    }
    mediaPlayer = null
    cleanupTempFile()

    try {
      tts?.stop()
    } catch (_: Exception) {
      // Ignore TTS stop errors
    }

    resolveActivePromise(false)
  }

  private fun buildWavHeader(pcmDataSize: Int, sampleRate: Int, channels: Int = 1, bitsPerSample: Int = 16): ByteArray {
    val byteRate = sampleRate * channels * bitsPerSample / 8
    val blockAlign = (channels * bitsPerSample / 8).toShort()
    val buffer = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)

    buffer.put("RIFF".toByteArray(Charsets.US_ASCII))
    buffer.putInt(36 + pcmDataSize)
    buffer.put("WAVE".toByteArray(Charsets.US_ASCII))
    buffer.put("fmt ".toByteArray(Charsets.US_ASCII))
    buffer.putInt(16) // PCM chunk size
    buffer.putShort(1) // AudioFormat = 1 (PCM)
    buffer.putShort(channels.toShort())
    buffer.putInt(sampleRate)
    buffer.putInt(byteRate)
    buffer.putShort(blockAlign)
    buffer.putShort(bitsPerSample.toShort())
    buffer.put("data".toByteArray(Charsets.US_ASCII))
    buffer.putInt(pcmDataSize)

    return buffer.array()
  }

  private fun playFile(file: File, promise: Promise) {
    try {
      val player = MediaPlayer()
      mediaPlayer = player
      activePromise = promise
      tempAudioFile = file

      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      player.setDataSource(file.absolutePath)
      player.setOnCompletionListener { mp ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
        }
        cleanupTempFile()
        resolveActivePromise(true)
      }
      player.setOnErrorListener { mp, _, _ ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
        }
        cleanupTempFile()
        val p = activePromise
        activePromise = null
        p?.reject("ERR_AUDIO_PLAYBACK", "Failed to play AI voice audio.")
        true
      }
      player.prepare()
      player.start()
    } catch (e: Exception) {
      stopInternal()
      promise.reject("ERR_AUDIO_PLAYBACK", e)
    }
  }

  @ReactMethod
  fun playPcmBase64(base64Pcm: String, sampleRate: Int, promise: Promise) {
    stopInternal()
    try {
      val pcmBytes = Base64.decode(base64Pcm, Base64.DEFAULT)
      if (pcmBytes.isEmpty()) {
        promise.reject("ERR_EMPTY_AUDIO", "Empty PCM audio payload.")
        return
      }
      val safeRate = if (sampleRate > 0) sampleRate else 24000
      val wavHeader = buildWavHeader(pcmBytes.size, safeRate)
      val outFile = File(reactContext.cacheDir, "financy_ai_tts_${System.currentTimeMillis()}.wav")
      FileOutputStream(outFile).use { fos ->
        fos.write(wavHeader)
        fos.write(pcmBytes)
      }
      playFile(outFile, promise)
    } catch (e: Exception) {
      promise.reject("ERR_PCM_DECODE", e)
    }
  }

  @ReactMethod
  fun playAudioBase64(base64Audio: String, extension: String, promise: Promise) {
    stopInternal()
    try {
      val audioBytes = Base64.decode(base64Audio, Base64.DEFAULT)
      if (audioBytes.isEmpty()) {
        promise.reject("ERR_EMPTY_AUDIO", "Empty audio payload.")
        return
      }
      val safeExt = extension.replace(Regex("[^a-zA-Z0-9]"), "").ifEmpty { "wav" }
      val outFile = File(reactContext.cacheDir, "financy_ai_tts_${System.currentTimeMillis()}.$safeExt")
      FileOutputStream(outFile).use { fos ->
        fos.write(audioBytes)
      }
      playFile(outFile, promise)
    } catch (e: Exception) {
      promise.reject("ERR_AUDIO_DECODE", e)
    }
  }

  @ReactMethod
  fun speakText(text: String, localeTag: String, promise: Promise) {
    stopInternal()
    val cleanText = text.trim()
    if (cleanText.isEmpty()) {
      promise.resolve(false)
      return
    }

    val startSpeaking: (TextToSpeech) -> Unit = { engine ->
      try {
        val locale = Locale.forLanguageTag(localeTag.ifEmpty { "ar-EG" })
        val langResult = engine.setLanguage(locale)
        if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
          if (localeTag.startsWith("ar")) {
            engine.setLanguage(Locale("ar"))
          } else {
            engine.setLanguage(Locale.US)
          }
        }
        engine.setSpeechRate(1.02f)

        val utteranceId = UUID.randomUUID().toString()
        activePromise = promise
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(id: String?) {}
          override fun onDone(id: String?) {
            if (id == utteranceId) {
              resolveActivePromise(true)
            }
          }
          @Deprecated("Deprecated in Java")
          override fun onError(id: String?) {
            if (id == utteranceId) {
              resolveActivePromise(false)
            }
          }
          override fun onError(id: String?, errorCode: Int) {
            if (id == utteranceId) {
              resolveActivePromise(false)
            }
          }
        })

        val params = Bundle()
        engine.speak(cleanText, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
      } catch (e: Exception) {
        activePromise = null
        promise.reject("ERR_TTS_SPEAK", e)
      }
    }

    val existing = tts
    if (existing != null && ttsReady) {
      startSpeaking(existing)
      return
    }

    tts = TextToSpeech(reactContext) { status ->
      if (status == TextToSpeech.SUCCESS) {
        ttsReady = true
        tts?.let { startSpeaking(it) }
      } else {
        ttsReady = false
        promise.reject("ERR_TTS_INIT", "Android TextToSpeech initialization failed.")
      }
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    stopInternal()
    promise.resolve(true)
  }

  override fun invalidate() {
    stopInternal()
    try {
      tts?.shutdown()
    } catch (_: Exception) {
    }
    tts = null
    ttsReady = false
    super.invalidate()
  }
}

class VoicePlayerPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(VoicePlayerModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
