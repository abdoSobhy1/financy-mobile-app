package com.sobhy.financy

import android.media.AudioAttributes
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.ViewManager
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID

class VoicePlayerModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private var mediaPlayer: MediaPlayer? = null
  private var activeFileUri: String? = null
  private var isPausedState = false
  private var tempChunkFile: File? = null

  private var mediaRecorder: MediaRecorder? = null
  private var recordingFile: File? = null
  private var recordingStartMs: Long = 0L

  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var activeBlockingPromise: Promise? = null

  override fun getName(): String = "VoicePlayerModule"

  private fun getVoiceStorageDir(): File {
    val dir = File(reactContext.filesDir, "ai_voice")
    if (!dir.exists()) {
      dir.mkdirs()
    }
    return dir
  }

  private fun resolveFilePath(uriOrPath: String): String {
    return if (uriOrPath.startsWith("file://")) {
      Uri.parse(uriOrPath).path ?: uriOrPath.removePrefix("file://")
    } else {
      uriOrPath
    }
  }

  private fun resolveBlockingPromise(value: Boolean) {
    val promise = activeBlockingPromise
    activeBlockingPromise = null
    try {
      promise?.resolve(value)
    } catch (_: Exception) {
    }
  }

  private fun cleanupTempChunkFile() {
    try {
      tempChunkFile?.delete()
    } catch (_: Exception) {
    }
    tempChunkFile = null
  }

  private fun stopPlaybackInternal() {
    try {
      mediaPlayer?.let { player ->
        if (player.isPlaying) {
          player.stop()
        }
        player.reset()
        player.release()
      }
    } catch (_: Exception) {
    }
    mediaPlayer = null
    activeFileUri = null
    isPausedState = false
    cleanupTempChunkFile()

    try {
      tts?.stop()
    } catch (_: Exception) {
    }

    resolveBlockingPromise(false)
  }

  private fun buildWavHeader(
    pcmDataSize: Int,
    sampleRate: Int,
    channels: Int = 1,
    bitsPerSample: Int = 16
  ): ByteArray {
    val byteRate = sampleRate * channels * bitsPerSample / 8
    val blockAlign = (channels * bitsPerSample / 8).toShort()
    val buffer = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)

    buffer.put("RIFF".toByteArray(Charsets.US_ASCII))
    buffer.putInt(36 + pcmDataSize)
    buffer.put("WAVE".toByteArray(Charsets.US_ASCII))
    buffer.put("fmt ".toByteArray(Charsets.US_ASCII))
    buffer.putInt(16)
    buffer.putShort(1)
    buffer.putShort(channels.toShort())
    buffer.putInt(sampleRate)
    buffer.putInt(byteRate)
    buffer.putShort(blockAlign)
    buffer.putShort(bitsPerSample.toShort())
    buffer.put("data".toByteArray(Charsets.US_ASCII))
    buffer.putInt(pcmDataSize)

    return buffer.array()
  }

  private fun readDurationMs(file: File, fallbackMs: Long): Long {
    var retriever: MediaMetadataRetriever? = null
    return try {
      retriever = MediaMetadataRetriever()
      retriever.setDataSource(file.absolutePath)
      val raw = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
      raw?.toLongOrNull() ?: fallbackMs
    } catch (_: Exception) {
      fallbackMs
    } finally {
      try {
        retriever?.release()
      } catch (_: Exception) {
      }
    }
  }

  // ── Voice Recording (AAC .m4a saved permanently in app filesDir/ai_voice) ──

  @ReactMethod
  fun startRecording(promise: Promise) {
    stopPlaybackInternal()
    cancelRecordingInternal()

    try {
      val outFile = File(getVoiceStorageDir(), "user_voice_${System.currentTimeMillis()}.m4a")
      val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        MediaRecorder(reactContext)
      } else {
        @Suppress("DEPRECATION")
        MediaRecorder()
      }

      recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
      recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      recorder.setAudioSamplingRate(24000)
      recorder.setAudioEncodingBitRate(64000)
      recorder.setAudioChannels(1)
      recorder.setOutputFile(outFile.absolutePath)
      recorder.prepare()
      recorder.start()

      mediaRecorder = recorder
      recordingFile = outFile
      recordingStartMs = System.currentTimeMillis()

      val result = Arguments.createMap()
      result.putString("uri", "file://${outFile.absolutePath}")
      promise.resolve(result)
    } catch (e: Exception) {
      cancelRecordingInternal()
      promise.reject("ERR_RECORD_START", e)
    }
  }

  private fun cancelRecordingInternal() {
    try {
      mediaRecorder?.let { rec ->
        try {
          rec.stop()
        } catch (_: Exception) {
        }
        rec.reset()
        rec.release()
      }
    } catch (_: Exception) {
    }
    mediaRecorder = null
    try {
      recordingFile?.delete()
    } catch (_: Exception) {
    }
    recordingFile = null
    recordingStartMs = 0L
  }

  @ReactMethod
  fun stopRecording(promise: Promise) {
    val rec = mediaRecorder
    val file = recordingFile
    val elapsed = if (recordingStartMs > 0L) {
      (System.currentTimeMillis() - recordingStartMs).coerceAtLeast(0L)
    } else {
      0L
    }

    mediaRecorder = null
    recordingFile = null
    recordingStartMs = 0L

    if (rec == null || file == null) {
      promise.reject("ERR_NO_RECORDING", "No active recording.")
      return
    }

    try {
      rec.stop()
    } catch (_: Exception) {
      // Short recordings can throw on stop; verify file length below
    } finally {
      try {
        rec.reset()
        rec.release()
      } catch (_: Exception) {
      }
    }

    if (!file.exists() || file.length() < 256L) {
      try {
        file.delete()
      } catch (_: Exception) {
      }
      promise.reject("ERR_RECORD_TOO_SHORT", "Recording was too short. Hold or speak a little longer.")
      return
    }

    val durationMs = readDurationMs(file, elapsed)
    val result = Arguments.createMap()
    result.putString("uri", "file://${file.absolutePath}")
    result.putDouble("durationMs", durationMs.toDouble())
    promise.resolve(result)
  }

  @ReactMethod
  fun cancelRecording(promise: Promise) {
    cancelRecordingInternal()
    promise.resolve(true)
  }

  // ── Seekable Audio Playback for Saved Voice Notes ──

  @ReactMethod
  fun playFile(uriOrPath: String, startPositionMs: Int, promise: Promise) {
    stopPlaybackInternal()
    try {
      val path = resolveFilePath(uriOrPath)
      val file = File(path)
      if (!file.exists()) {
        promise.reject("ERR_AUDIO_MISSING", "Audio file not found.")
        return
      }

      val player = MediaPlayer()
      mediaPlayer = player
      activeFileUri = uriOrPath
      isPausedState = false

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
          activeFileUri = null
          isPausedState = false
        }
      }
      player.setOnErrorListener { mp, _, _ ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
          activeFileUri = null
          isPausedState = false
        }
        true
      }

      player.prepare()
      val duration = player.duration
      if (startPositionMs > 0 && startPositionMs < duration) {
        player.seekTo(startPositionMs)
      }
      player.start()

      val result = Arguments.createMap()
      result.putString("uri", uriOrPath)
      result.putDouble("durationMs", duration.toDouble())
      result.putDouble("positionMs", player.currentPosition.toDouble())
      promise.resolve(result)
    } catch (e: Exception) {
      stopPlaybackInternal()
      promise.reject("ERR_AUDIO_PLAYBACK", e)
    }
  }

  @ReactMethod
  fun pause(promise: Promise) {
    try {
      val player = mediaPlayer
      if (player != null && player.isPlaying) {
        player.pause()
        isPausedState = true
      }
      val result = Arguments.createMap()
      result.putDouble("positionMs", (player?.currentPosition ?: 0).toDouble())
      result.putDouble("durationMs", (player?.duration ?: 0).toDouble())
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("ERR_AUDIO_PAUSE", e)
    }
  }

  @ReactMethod
  fun resume(promise: Promise) {
    try {
      val player = mediaPlayer
      if (player != null && !player.isPlaying) {
        player.start()
        isPausedState = false
      }
      val result = Arguments.createMap()
      result.putDouble("positionMs", (player?.currentPosition ?: 0).toDouble())
      result.putDouble("durationMs", (player?.duration ?: 0).toDouble())
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("ERR_AUDIO_RESUME", e)
    }
  }

  @ReactMethod
  fun seekTo(positionMs: Int, promise: Promise) {
    try {
      val player = mediaPlayer
      if (player == null) {
        promise.resolve(false)
        return
      }
      val clamped = positionMs.coerceIn(0, player.duration.coerceAtLeast(0))
      player.seekTo(clamped)
      val result = Arguments.createMap()
      result.putDouble("positionMs", clamped.toDouble())
      result.putDouble("durationMs", player.duration.toDouble())
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("ERR_AUDIO_SEEK", e)
    }
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    try {
      val player = mediaPlayer
      val result = Arguments.createMap()
      result.putBoolean("isPlaying", player?.isPlaying == true)
      result.putBoolean("isPaused", isPausedState && player != null)
      result.putString("uri", activeFileUri)
      result.putDouble("positionMs", (player?.currentPosition ?: 0).toDouble())
      result.putDouble("durationMs", (player?.duration ?: 0).toDouble())
      promise.resolve(result)
    } catch (_: Exception) {
      val result = Arguments.createMap()
      result.putBoolean("isPlaying", false)
      result.putBoolean("isPaused", false)
      result.putNull("uri")
      result.putDouble("positionMs", 0.0)
      result.putDouble("durationMs", 0.0)
      promise.resolve(result)
    }
  }

  // ── Streaming PCM Playback & Persistent Multi-Chunk WAV Builder ──

  @ReactMethod
  fun playPcmBase64(base64Pcm: String, sampleRate: Int, promise: Promise) {
    stopPlaybackInternal()
    try {
      val pcmBytes = Base64.decode(base64Pcm, Base64.DEFAULT)
      if (pcmBytes.isEmpty()) {
        promise.reject("ERR_EMPTY_AUDIO", "Empty PCM audio payload.")
        return
      }
      val safeRate = if (sampleRate > 0) sampleRate else 24000
      val wavHeader = buildWavHeader(pcmBytes.size, safeRate)
      val outFile = File(reactContext.cacheDir, "financy_ai_chunk_${System.currentTimeMillis()}.wav")
      FileOutputStream(outFile).use { fos ->
        fos.write(wavHeader)
        fos.write(pcmBytes)
      }

      val player = MediaPlayer()
      mediaPlayer = player
      activeBlockingPromise = promise
      tempChunkFile = outFile
      activeFileUri = "stream://chunk"
      isPausedState = false

      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      player.setDataSource(outFile.absolutePath)
      player.setOnCompletionListener { mp ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
          activeFileUri = null
          isPausedState = false
        }
        cleanupTempChunkFile()
        resolveBlockingPromise(true)
      }
      player.setOnErrorListener { mp, _, _ ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
          activeFileUri = null
          isPausedState = false
        }
        cleanupTempChunkFile()
        val p = activeBlockingPromise
        activeBlockingPromise = null
        p?.reject("ERR_AUDIO_PLAYBACK", "Failed to play AI voice chunk.")
        true
      }
      player.prepare()
      player.start()
    } catch (e: Exception) {
      stopPlaybackInternal()
      promise.reject("ERR_PCM_DECODE", e)
    }
  }

  @ReactMethod
  fun savePcmChunksToWav(
    base64Chunks: ReadableArray,
    sampleRate: Int,
    fileName: String,
    promise: Promise
  ) {
    try {
      val safeRate = if (sampleRate > 0) sampleRate else 24000
      val pcmStream = ByteArrayOutputStream()
      for (i in 0 until base64Chunks.size()) {
        val chunk = base64Chunks.getString(i)
        if (!chunk.isNullOrEmpty()) {
          val decoded = Base64.decode(chunk, Base64.DEFAULT)
          if (decoded.isNotEmpty()) {
            pcmStream.write(decoded)
          }
        }
      }
      val allPcm = pcmStream.toByteArray()
      if (allPcm.isEmpty()) {
        promise.reject("ERR_EMPTY_PCM", "No PCM audio chunks provided.")
        return
      }

      val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        .ifEmpty { "ai_reply_${System.currentTimeMillis()}.wav" }
      val finalName = if (safeName.endsWith(".wav")) safeName else "$safeName.wav"
      val outFile = File(getVoiceStorageDir(), finalName)
      val wavHeader = buildWavHeader(allPcm.size, safeRate)
      FileOutputStream(outFile).use { fos ->
        fos.write(wavHeader)
        fos.write(allPcm)
      }

      val durationMs = (allPcm.size.toDouble() / (safeRate * 2.0)) * 1000.0
      val result = Arguments.createMap()
      result.putString("uri", "file://${outFile.absolutePath}")
      result.putDouble("durationMs", durationMs)
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("ERR_SAVE_WAV", e)
    }
  }

  @ReactMethod
  fun playAudioBase64(base64Audio: String, extension: String, promise: Promise) {
    stopPlaybackInternal()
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

      val player = MediaPlayer()
      mediaPlayer = player
      activeBlockingPromise = promise
      tempChunkFile = outFile
      activeFileUri = "stream://audio"
      isPausedState = false

      player.setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      player.setDataSource(outFile.absolutePath)
      player.setOnCompletionListener { mp ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
          activeFileUri = null
          isPausedState = false
        }
        cleanupTempChunkFile()
        resolveBlockingPromise(true)
      }
      player.setOnErrorListener { mp, _, _ ->
        try {
          mp.release()
        } catch (_: Exception) {
        }
        if (mediaPlayer === mp) {
          mediaPlayer = null
          activeFileUri = null
          isPausedState = false
        }
        cleanupTempChunkFile()
        val p = activeBlockingPromise
        activeBlockingPromise = null
        p?.reject("ERR_AUDIO_PLAYBACK", "Failed to play AI voice audio.")
        true
      }
      player.prepare()
      player.start()
    } catch (e: Exception) {
      stopPlaybackInternal()
      promise.reject("ERR_AUDIO_DECODE", e)
    }
  }

  // ── Android Native TextToSpeech Fallback ──

  @ReactMethod
  fun speakText(text: String, localeTag: String, promise: Promise) {
    stopPlaybackInternal()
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
            engine.setLanguage(Locale.forLanguageTag("ar"))
          } else {
            engine.setLanguage(Locale.US)
          }
        }
        engine.setSpeechRate(1.02f)

        val utteranceId = UUID.randomUUID().toString()
        activeBlockingPromise = promise
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(id: String?) {}
          override fun onDone(id: String?) {
            if (id == utteranceId) {
              resolveBlockingPromise(true)
            }
          }
          @Deprecated("Deprecated in Java")
          override fun onError(id: String?) {
            if (id == utteranceId) {
              resolveBlockingPromise(false)
            }
          }
          override fun onError(id: String?, errorCode: Int) {
            if (id == utteranceId) {
              resolveBlockingPromise(false)
            }
          }
        })

        val params = Bundle()
        engine.speak(cleanText, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
      } catch (e: Exception) {
        activeBlockingPromise = null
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
    stopPlaybackInternal()
    promise.resolve(true)
  }

  override fun invalidate() {
    stopPlaybackInternal()
    cancelRecordingInternal()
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
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(VoicePlayerModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
