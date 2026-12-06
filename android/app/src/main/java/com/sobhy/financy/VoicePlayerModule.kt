package com.sobhy.financy

import android.content.Context
import android.database.ContentObserver
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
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
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min
import kotlin.math.sqrt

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

  // Gemini Live API full-duplex PCM streaming state
  private var liveAudioRecord: AudioRecord? = null
  private var liveAec: AcousticEchoCanceler? = null
  private var liveNs: NoiseSuppressor? = null
  private var liveMicThread: Thread? = null
  private val liveMicActive = AtomicBoolean(false)
  private val liveMicMuted = AtomicBoolean(false)

  private var liveAudioTrack: AudioTrack? = null
  private val livePlaybackExecutor = Executors.newSingleThreadExecutor()
  private val livePlaybackGeneration = AtomicLong(0L)
  @Volatile private var liveUsingVoiceCommStream: Boolean = false
  private var volumeContentObserver: ContentObserver? = null
  private var previousAudioMode: Int = AudioManager.MODE_NORMAL
  private var audioModeOverridden = false
  private var usedCommunicationDeviceApi = false

  // Transient Audio Focus manager (auto-pauses Spotify/YouTube/media and resumes when done)
  private val focusLock = Any()
  private val activeFocusHolders = mutableSetOf<String>()
  private var audioFocusRequest: AudioFocusRequest? = null
  private var hasLegacyAudioFocus = false
  private var currentFocusExclusive = false
  private val focusHandler = Handler(Looper.getMainLooper())
  private var pendingFocusAbandonRunnable: Runnable? = null
  private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { /* handled transiently */ }

  private fun acquireAudioFocus(holder: String, exclusive: Boolean = false, forCommunication: Boolean = false) {
    synchronized(focusLock) {
      pendingFocusAbandonRunnable?.let { focusHandler.removeCallbacks(it) }
      pendingFocusAbandonRunnable = null

      val alreadyHeld = activeFocusHolders.isNotEmpty()
      activeFocusHolders.add(holder)

      // Only re-request if not held yet, or upgrading to exclusive focus for recording/live
      if (alreadyHeld && (!exclusive || currentFocusExclusive)) {
        return
      }

      try {
        val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        val gainType = if (exclusive) {
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE
        } else {
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          audioFocusRequest?.let { prev ->
            try {
              am.abandonAudioFocusRequest(prev)
            } catch (_: Exception) {
            }
          }
          val attrs = AudioAttributes.Builder()
            .setUsage(
              if (forCommunication) AudioAttributes.USAGE_VOICE_COMMUNICATION
              else AudioAttributes.USAGE_MEDIA
            )
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
          val req = AudioFocusRequest.Builder(gainType)
            .setAudioAttributes(attrs)
            .setAcceptsDelayedFocusGain(false)
            .setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener(audioFocusChangeListener)
            .build()
          am.requestAudioFocus(req)
          audioFocusRequest = req
          currentFocusExclusive = exclusive
        } else {
          @Suppress("DEPRECATION")
          am.requestAudioFocus(
            audioFocusChangeListener,
            if (forCommunication) AudioManager.STREAM_VOICE_CALL else AudioManager.STREAM_MUSIC,
            gainType
          )
          hasLegacyAudioFocus = true
          currentFocusExclusive = exclusive
        }
      } catch (_: Exception) {
      }
    }
  }

  private fun abandonAudioFocusNowLocked() {
    pendingFocusAbandonRunnable?.let { focusHandler.removeCallbacks(it) }
    pendingFocusAbandonRunnable = null
    try {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      if (am != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          audioFocusRequest?.let { req ->
            try {
              am.abandonAudioFocusRequest(req)
            } catch (_: Exception) {
            }
          }
        } else if (hasLegacyAudioFocus) {
          @Suppress("DEPRECATION")
          am.abandonAudioFocus(audioFocusChangeListener)
        }
      }
    } catch (_: Exception) {
    } finally {
      audioFocusRequest = null
      hasLegacyAudioFocus = false
      currentFocusExclusive = false
    }
  }

  private fun releaseAudioFocus(holder: String, graceDelayMs: Long = 0L) {
    synchronized(focusLock) {
      activeFocusHolders.remove(holder)
      if (activeFocusHolders.isNotEmpty()) return

      pendingFocusAbandonRunnable?.let { focusHandler.removeCallbacks(it) }
      pendingFocusAbandonRunnable = null

      if (graceDelayMs <= 0L) {
        abandonAudioFocusNowLocked()
      } else {
        val runnable = Runnable {
          synchronized(focusLock) {
            pendingFocusAbandonRunnable = null
            if (activeFocusHolders.isEmpty()) {
              abandonAudioFocusNowLocked()
            }
          }
        }
        pendingFocusAbandonRunnable = runnable
        focusHandler.postDelayed(runnable, graceDelayMs)
      }
    }
  }

  private fun releaseAllAudioFocusImmediately() {
    synchronized(focusLock) {
      activeFocusHolders.clear()
      abandonAudioFocusNowLocked()
    }
  }

  @ReactMethod
  fun requestAudioFocus(forCommunication: Boolean, promise: Promise) {
    acquireAudioFocus("external", exclusive = true, forCommunication = forCommunication)
    promise.resolve(true)
  }

  @ReactMethod
  fun abandonAudioFocus(promise: Promise) {
    releaseAudioFocus("external", graceDelayMs = 0L)
    promise.resolve(true)
  }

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

    releaseAudioFocus("playback", graceDelayMs = 0L)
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
      acquireAudioFocus("recording", exclusive = true)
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
    releaseAudioFocus("recording", graceDelayMs = 0L)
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
      releaseAudioFocus("recording", graceDelayMs = 0L)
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
      releaseAudioFocus("recording", graceDelayMs = 0L)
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
  fun fileExists(uriOrPath: String, promise: Promise) {
    try {
      val path = resolveFilePath(uriOrPath)
      val file = File(path)
      promise.resolve(file.exists() && file.length() > 100L)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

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
        releaseAudioFocus("playback", graceDelayMs = 0L)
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
        releaseAudioFocus("playback", graceDelayMs = 0L)
        true
      }

      player.prepare()
      val duration = player.duration
      if (startPositionMs > 0 && startPositionMs < duration) {
        player.seekTo(startPositionMs)
      }
      acquireAudioFocus("playback", exclusive = false)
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
        releaseAudioFocus("playback", graceDelayMs = 0L)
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
        acquireAudioFocus("playback", exclusive = false)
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
        releaseAudioFocus("playback", graceDelayMs = 350L)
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
        releaseAudioFocus("playback", graceDelayMs = 350L)
        val p = activeBlockingPromise
        activeBlockingPromise = null
        p?.reject("ERR_AUDIO_PLAYBACK", "Failed to play AI voice chunk.")
        true
      }
      player.prepare()
      acquireAudioFocus("playback", exclusive = false)
      player.start()
    } catch (e: Exception) {
      stopPlaybackInternal()
      promise.reject("ERR_PCM_DECODE", e)
    }
  }

  private fun isRiffWav(bytes: ByteArray): Boolean {
    return bytes.size > 44 &&
      bytes[0] == 'R'.code.toByte() &&
      bytes[1] == 'I'.code.toByte() &&
      bytes[2] == 'F'.code.toByte() &&
      bytes[3] == 'F'.code.toByte() &&
      bytes[8] == 'W'.code.toByte() &&
      bytes[9] == 'A'.code.toByte() &&
      bytes[10] == 'V'.code.toByte() &&
      bytes[11] == 'E'.code.toByte()
  }

  private fun isCompressedAudio(bytes: ByteArray): Boolean {
    if (bytes.size < 4) return false
    // ID3 (MP3), MPEG sync frame (0xFF 0xE0+), OggS, fLaC
    val isId3 = bytes[0] == 'I'.code.toByte() && bytes[1] == 'D'.code.toByte() && bytes[2] == '3'.code.toByte()
    val isMp3Frame = (bytes[0].toInt() and 0xFF) == 0xFF && (bytes[1].toInt() and 0xE0) == 0xE0
    val isOgg = bytes[0] == 'O'.code.toByte() && bytes[1] == 'g'.code.toByte() && bytes[2] == 'g'.code.toByte() && bytes[3] == 'S'.code.toByte()
    val isFlac = bytes[0] == 'f'.code.toByte() && bytes[1] == 'L'.code.toByte() && bytes[2] == 'a'.code.toByte() && bytes[3] == 'C'.code.toByte()
    return isId3 || isMp3Frame || isOgg || isFlac
  }

  private fun findWavDataOffset(bytes: ByteArray): Int {
    // Walk RIFF subchunks cleanly to locate the "data" chunk payload offset
    var pos = 12
    while (pos + 8 <= bytes.size) {
      val isData =
        bytes[pos] == 'd'.code.toByte() &&
        bytes[pos + 1] == 'a'.code.toByte() &&
        bytes[pos + 2] == 't'.code.toByte() &&
        bytes[pos + 3] == 'a'.code.toByte()
      if (isData) return pos + 8
      val chunkSize =
        (bytes[pos + 4].toInt() and 0xFF) or
        ((bytes[pos + 5].toInt() and 0xFF) shl 8) or
        ((bytes[pos + 6].toInt() and 0xFF) shl 16) or
        ((bytes[pos + 7].toInt() and 0xFF) shl 24)
      if (chunkSize < 0) break
      pos += 8 + chunkSize + (chunkSize and 1)
    }
    return 44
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
      val decodedChunks = mutableListOf<ByteArray>()
      for (i in 0 until base64Chunks.size()) {
        val chunk = base64Chunks.getString(i)
        if (!chunk.isNullOrEmpty()) {
          val decoded = Base64.decode(chunk, Base64.DEFAULT)
          if (decoded.isNotEmpty()) {
            decodedChunks.add(decoded)
          }
        }
      }
      if (decodedChunks.isEmpty()) {
        promise.reject("ERR_EMPTY_PCM", "No PCM audio chunks provided.")
        return
      }

      val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        .ifEmpty { "ai_reply_${System.currentTimeMillis()}.wav" }

      // If the upstream TTS model returned already-encoded MP3/OGG/FLAC bytes, write directly
      // without wrapping them in a broken PCM WAV header!
      val firstChunk = decodedChunks[0]
      if (isCompressedAudio(firstChunk)) {
        val outFile = File(getVoiceStorageDir(), safeName.replace(Regex("\\.wav$", RegexOption.IGNORE_CASE), ".mp3"))
        FileOutputStream(outFile).use { fos ->
          for (chunk in decodedChunks) {
            fos.write(chunk)
          }
        }
        val durationMs = readDurationMs(outFile, 3500L).toDouble()
        val result = Arguments.createMap()
        result.putString("uri", "file://${outFile.absolutePath}")
        result.putDouble("durationMs", durationMs)
        promise.resolve(result)
        return
      }

      // If single chunk is already a valid RIFF WAV file, write it verbatim!
      if (decodedChunks.size == 1 && isRiffWav(firstChunk)) {
        val finalName = if (safeName.endsWith(".wav")) safeName else "$safeName.wav"
        val outFile = File(getVoiceStorageDir(), finalName)
        FileOutputStream(outFile).use { fos ->
          fos.write(firstChunk)
        }
        val fallbackMs = (((firstChunk.size - 44).coerceAtLeast(0).toDouble() / (safeRate * 2.0)) * 1000.0).toLong().coerceAtLeast(1000L)
        val durationMs = readDurationMs(outFile, fallbackMs).toDouble()
        val result = Arguments.createMap()
        result.putString("uri", "file://${outFile.absolutePath}")
        result.putDouble("durationMs", durationMs)
        promise.resolve(result)
        return
      }

      // Otherwise stitch raw PCM16 chunks (stripping any embedded RIFF headers cleanly)
      val pcmStream = ByteArrayOutputStream()
      for (chunk in decodedChunks) {
        if (isRiffWav(chunk)) {
          val offset = findWavDataOffset(chunk)
          if (offset < chunk.size) {
            pcmStream.write(chunk, offset, chunk.size - offset)
          }
        } else {
          pcmStream.write(chunk)
        }
      }
      val allPcm = pcmStream.toByteArray()
      if (allPcm.isEmpty()) {
        promise.reject("ERR_EMPTY_PCM", "No PCM audio payload found.")
        return
      }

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
  fun saveAudioBase64ToFile(
    base64Audio: String,
    fileName: String,
    promise: Promise
  ) {
    try {
      val audioBytes = Base64.decode(base64Audio, Base64.DEFAULT)
      if (audioBytes.isEmpty()) {
        promise.reject("ERR_EMPTY_AUDIO", "Empty audio payload.")
        return
      }
      val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        .ifEmpty { "ai_reply_${System.currentTimeMillis()}.wav" }
      val outFile = File(getVoiceStorageDir(), safeName)
      FileOutputStream(outFile).use { fos ->
        fos.write(audioBytes)
      }
      val durationMs = readDurationMs(outFile, 3000L).toDouble()
      val result = Arguments.createMap()
      result.putString("uri", "file://${outFile.absolutePath}")
      result.putDouble("durationMs", durationMs)
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("ERR_SAVE_AUDIO", e)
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
        releaseAudioFocus("playback", graceDelayMs = 350L)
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
        releaseAudioFocus("playback", graceDelayMs = 350L)
        val p = activeBlockingPromise
        activeBlockingPromise = null
        p?.reject("ERR_AUDIO_PLAYBACK", "Failed to play AI voice audio.")
        true
      }
      player.prepare()
      acquireAudioFocus("playback", exclusive = false)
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
              releaseAudioFocus("playback", graceDelayMs = 350L)
              resolveBlockingPromise(true)
            }
          }
          @Deprecated("Deprecated in Java")
          override fun onError(id: String?) {
            if (id == utteranceId) {
              releaseAudioFocus("playback", graceDelayMs = 350L)
              resolveBlockingPromise(false)
            }
          }
          override fun onError(id: String?, errorCode: Int) {
            if (id == utteranceId) {
              releaseAudioFocus("playback", graceDelayMs = 350L)
              resolveBlockingPromise(false)
            }
          }
        })

        val params = Bundle()
        acquireAudioFocus("playback", exclusive = false)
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

  // ── Gemini Live API Full-Duplex PCM Streaming ──────────────────────────

  private fun emitLiveMicChunk(base64Pcm: String, level: Double) {
    try {
      if (!reactContext.hasActiveReactInstance()) return
      val map = Arguments.createMap()
      map.putString("data", base64Pcm)
      map.putDouble("level", level)
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("onLiveMicChunk", map)
    } catch (_: Exception) {
    }
  }

  private fun emitLiveOutputLevel(level: Double) {
    try {
      if (!reactContext.hasActiveReactInstance()) return
      val map = Arguments.createMap()
      map.putDouble("level", level)
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("onLiveOutputLevel", map)
    } catch (_: Exception) {
    }
  }

  private fun computePcm16Level(buffer: ByteArray, bytesRead: Int): Double {
    if (bytesRead < 2) return 0.0
    var sumSquares = 0.0
    val sampleCount = bytesRead / 2
    var i = 0
    while (i + 1 < bytesRead) {
      val low = buffer[i].toInt() and 0xFF
      val high = buffer[i + 1].toInt()
      val sample = ((high shl 8) or low).toShort().toDouble() / 32768.0
      sumSquares += sample * sample
      i += 2
    }
    val rms = sqrt(sumSquares / sampleCount.coerceAtLeast(1))
    if (rms <= 1e-6) return 0.0
    val db = 20.0 * kotlin.math.log10(rms)
    val minDb = -52.0
    val maxDb = -8.0
    return ((db - minDb) / (maxDb - minDb)).coerceIn(0.0, 1.0)
  }

  private fun stopLiveMicInternal() {
    liveMicActive.set(false)
    liveMicMuted.set(false)
    try {
      liveMicThread?.interrupt()
    } catch (_: Exception) {
    }
    liveMicThread = null
    try {
      liveAec?.release()
    } catch (_: Exception) {
    }
    liveAec = null
    try {
      liveNs?.release()
    } catch (_: Exception) {
    }
    liveNs = null
    try {
      liveAudioRecord?.let { rec ->
        try {
          if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
            rec.stop()
          }
        } catch (_: Exception) {
        }
        rec.release()
      }
    } catch (_: Exception) {
    }
    liveAudioRecord = null
    releaseAudioFocus("live_mic", graceDelayMs = 0L)
  }

  private fun isExternalHeadsetDeviceType(type: Int): Boolean {
    if (
      type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
      type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
      type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
      type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
      type == AudioDeviceInfo.TYPE_USB_HEADSET
    ) {
      return true
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      if (type == AudioDeviceInfo.TYPE_BLE_HEADSET || type == AudioDeviceInfo.TYPE_BLE_SPEAKER) {
        return true
      }
    }
    return false
  }

  private fun computeVoiceCallPerceptualGain(am: AudioManager): Float {
    return try {
      val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL).coerceAtLeast(1)
      val minVol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        am.getStreamMinVolume(AudioManager.STREAM_VOICE_CALL).coerceIn(0, maxVol - 1)
      } else {
        1.coerceAtMost(maxVol - 1)
      }
      val curVol = am.getStreamVolume(AudioManager.STREAM_VOICE_CALL).coerceIn(minVol, maxVol)
      val span = (maxVol - minVol).coerceAtLeast(1)
      val norm = ((curVol - minVol).toFloat() / span.toFloat()).coerceIn(0f, 1f)
      // Samsung STREAM_VOICE_CALL stays very loud even at its lowest notch; apply a smooth
      // perceptual gain curve so turning Call Volume down makes the speaker genuinely quiet (0.05f -> 1.0f).
      0.05f + 0.95f * (norm * norm)
    } catch (_: Exception) {
      1.0f
    }
  }

  private fun syncLiveTrackVolume() {
    val track = liveAudioTrack ?: return
    if (!liveUsingVoiceCommStream) {
      try {
        track.setVolume(1.0f)
      } catch (_: Exception) {
      }
      return
    }
    try {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      val gain = computeVoiceCallPerceptualGain(am)
      track.setVolume(gain)
    } catch (_: Exception) {
    }
  }

  private fun registerVolumeObserver() {
    unregisterVolumeObserver()
    try {
      val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
          syncLiveTrackVolume()
        }
      }
      reactContext.contentResolver.registerContentObserver(
        Settings.System.CONTENT_URI,
        true,
        observer
      )
      volumeContentObserver = observer
    } catch (_: Exception) {
    }
  }

  private fun unregisterVolumeObserver() {
    val obs = volumeContentObserver ?: return
    volumeContentObserver = null
    try {
      reactContext.contentResolver.unregisterContentObserver(obs)
    } catch (_: Exception) {
    }
  }

  private fun stopLiveAudioPlaybackInternal() {
    livePlaybackGeneration.incrementAndGet()
    liveUsingVoiceCommStream = false
    unregisterVolumeObserver()
    val track = liveAudioTrack
    liveAudioTrack = null
    try {
      track?.let { t ->
        try {
          t.pause()
          t.flush()
          t.stop()
        } catch (_: Exception) {
        }
        t.release()
      }
    } catch (_: Exception) {
    }

    if (audioModeOverridden || usedCommunicationDeviceApi) {
      val hadCommApi = usedCommunicationDeviceApi
      val hadModeOverride = audioModeOverridden
      audioModeOverridden = false
      usedCommunicationDeviceApi = false
      try {
        val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        am?.let {
          if (hadCommApi && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            it.clearCommunicationDevice()
          }
          if (hadModeOverride) {
            @Suppress("DEPRECATION")
            it.isSpeakerphoneOn = false
            it.mode = previousAudioMode
          }
        }
      } catch (_: Exception) {
      }
    }
    releaseAudioFocus("live_play", graceDelayMs = 0L)
  }

  @ReactMethod
  fun startLiveMicStream(sampleRate: Int, promise: Promise) {
    stopPlaybackInternal()
    cancelRecordingInternal()
    stopLiveMicInternal()

    val safeRate = if (sampleRate in 8000..48000) sampleRate else 16000
    try {
      val minBuf = AudioRecord.getMinBufferSize(
        safeRate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
      if (minBuf == AudioRecord.ERROR || minBuf == AudioRecord.ERROR_BAD_VALUE) {
        promise.reject("ERR_LIVE_MIC_BUF", "Unsupported audio buffer size.")
        return
      }

      val hasExternalHeadset = try {
        val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        am?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.any { dev ->
          isExternalHeadsetDeviceType(dev.type)
        } == true
      } catch (_: Exception) {
        false
      }

      // Use VOICE_RECOGNITION when wearing earbuds/headphones (no speaker echo -> crisp wideband 16kHz
      // without aggressive telecom bandpass/SCO narrowband compression that hurts Egyptian Arabic ASR!).
      // Use VOICE_COMMUNICATION when on phone loudspeaker so hardware AEC cancels speaker echo.
      val preferredSource = if (hasExternalHeadset) {
        MediaRecorder.AudioSource.VOICE_RECOGNITION
      } else {
        MediaRecorder.AudioSource.VOICE_COMMUNICATION
      }

      val chunkBytes = (safeRate / 10) * 2 // ~100ms mono 16-bit PCM (3200 bytes at 16kHz)
      val bufferSize = maxOf(minBuf * 2, chunkBytes * 2)
      var recorder = AudioRecord(
        preferredSource,
        safeRate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        bufferSize
      )

      if (recorder.state != AudioRecord.STATE_INITIALIZED && preferredSource != MediaRecorder.AudioSource.MIC) {
        try {
          recorder.release()
        } catch (_: Exception) {
        }
        recorder = AudioRecord(
          MediaRecorder.AudioSource.MIC,
          safeRate,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          bufferSize
        )
      }

      if (recorder.state != AudioRecord.STATE_INITIALIZED) {
        recorder.release()
        promise.reject("ERR_LIVE_MIC_INIT", "AudioRecord failed to initialize.")
        return
      }

      // Enable hardware acoustic echo cancellation & noise suppression when supported.
      // Only attach AEC on built-in loudspeaker; on earbuds/headphones skip AEC to preserve natural vocal clarity.
      if (!hasExternalHeadset) {
        try {
          if (AcousticEchoCanceler.isAvailable()) {
            liveAec = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply { enabled = true }
          }
        } catch (_: Exception) {
        }
      }
      try {
        if (NoiseSuppressor.isAvailable()) {
          liveNs = NoiseSuppressor.create(recorder.audioSessionId)?.apply { enabled = true }
        }
      } catch (_: Exception) {
      }

      liveAudioRecord = recorder
      liveMicActive.set(true)
      liveMicMuted.set(false)
      acquireAudioFocus("live_mic", exclusive = true, forCommunication = !hasExternalHeadset)
      recorder.startRecording()

      val thread = Thread({
        val buf = ByteArray(chunkBytes)
        while (liveMicActive.get() && !Thread.currentThread().isInterrupted) {
          val read = try {
            recorder.read(buf, 0, buf.size)
          } catch (_: Exception) {
            break
          }
          if (read <= 0) continue
          if (liveMicMuted.get()) {
            emitLiveMicChunk("", 0.0)
            continue
          }
          val level = computePcm16Level(buf, read)
          val base64 = Base64.encodeToString(buf, 0, read, Base64.NO_WRAP)
          emitLiveMicChunk(base64, level)
        }
      }, "FinancyLiveMicThread")
      thread.priority = Thread.NORM_PRIORITY + 1
      liveMicThread = thread
      thread.start()

      promise.resolve(true)
    } catch (e: Exception) {
      stopLiveMicInternal()
      promise.reject("ERR_LIVE_MIC_START", e)
    }
  }

  @ReactMethod
  fun setLiveMicMuted(muted: Boolean) {
    liveMicMuted.set(muted)
  }

  @ReactMethod
  fun stopLiveMicStream(promise: Promise) {
    stopLiveMicInternal()
    promise.resolve(true)
  }

  @ReactMethod
  fun startLiveAudioPlayback(sampleRate: Int, promise: Promise) {
    stopLiveAudioPlaybackInternal()
    val safeRate = if (sampleRate in 8000..48000) sampleRate else 24000
    try {
      // Hybrid optimal audio routing:
      // - Bluetooth earbuds / wired headphones: MODE_NORMAL + USAGE_MEDIA (full A2DP stereo,
      //   0-100% Media Volume, 16kHz wideband mic, zero echo, true full-duplex barge-in!).
      // - Phone loudspeaker (no headset): MODE_IN_COMMUNICATION + BUILTIN_SPEAKER +
      //   USAGE_VOICE_COMMUNICATION so hardware AcousticEchoCanceler works (true full-duplex
      //   barge-in with zero self-interruption), PLUS real-time perceptual AudioTrack.setVolume()
      //   mapped to STREAM_VOICE_CALL so Volume Down smoothly lowers speakerphone to a quiet whisper!
      var useVoiceCommAttributes = false
      try {
        val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        am?.let {
          val outputDevices = it.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
          val hasExternalHeadset = outputDevices.any { dev -> isExternalHeadsetDeviceType(dev.type) }

          if (!hasExternalHeadset) {
            previousAudioMode = it.mode
            it.mode = AudioManager.MODE_IN_COMMUNICATION
            audioModeOverridden = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              val speaker = it.availableCommunicationDevices.firstOrNull { d ->
                d.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
              }
              if (speaker != null) {
                it.setCommunicationDevice(speaker)
                usedCommunicationDeviceApi = true
              } else {
                @Suppress("DEPRECATION")
                it.isSpeakerphoneOn = true
              }
            } else {
              @Suppress("DEPRECATION")
              it.isSpeakerphoneOn = true
            }
            useVoiceCommAttributes = true
          }
        }
      } catch (_: Exception) {
      }

      val minBuf = AudioTrack.getMinBufferSize(
        safeRate,
        AudioFormat.CHANNEL_OUT_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
      val bufferSize = maxOf(minBuf * 3, safeRate * 2 / 4) // >= 250ms smooth ring buffer

      val attrs = AudioAttributes.Builder()
        .setUsage(
          if (useVoiceCommAttributes) AudioAttributes.USAGE_VOICE_COMMUNICATION
          else AudioAttributes.USAGE_MEDIA
        )
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

      val format = AudioFormat.Builder()
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(safeRate)
        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
        .build()

      val track = AudioTrack.Builder()
        .setAudioAttributes(attrs)
        .setAudioFormat(format)
        .setTransferMode(AudioTrack.MODE_STREAM)
        .setBufferSizeInBytes(bufferSize)
        .build()

      liveUsingVoiceCommStream = useVoiceCommAttributes
      liveAudioTrack = track
      if (useVoiceCommAttributes) {
        syncLiveTrackVolume()
        registerVolumeObserver()
      }

      acquireAudioFocus("live_play", exclusive = true, forCommunication = useVoiceCommAttributes)
      track.play()
      promise.resolve(true)
    } catch (e: Exception) {
      stopLiveAudioPlaybackInternal()
      promise.reject("ERR_LIVE_PLAY_START", e)
    }
  }

  @ReactMethod
  fun feedLiveAudioChunk(base64Pcm: String) {
    val generation = livePlaybackGeneration.get()
    if (base64Pcm.isBlank()) return
    livePlaybackExecutor.execute {
      if (livePlaybackGeneration.get() != generation) return@execute
      val track = liveAudioTrack ?: return@execute
      try {
        val pcmBytes = Base64.decode(base64Pcm, Base64.DEFAULT)
        if (pcmBytes.isEmpty()) return@execute
        if (liveUsingVoiceCommStream) {
          syncLiveTrackVolume()
        }
        if (track.playState != AudioTrack.PLAYSTATE_PLAYING) {
          track.play()
        }
        val outLevel = computePcm16Level(pcmBytes, pcmBytes.size)
        emitLiveOutputLevel(outLevel)
        track.write(pcmBytes, 0, pcmBytes.size)
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun clearLiveAudioPlayback() {
    livePlaybackGeneration.incrementAndGet()
    val track = liveAudioTrack ?: return
    try {
      track.pause()
      track.flush()
      track.play()
    } catch (_: Exception) {
    }
  }

  @ReactMethod
  fun stopLiveAudioPlayback(promise: Promise) {
    stopLiveAudioPlaybackInternal()
    promise.resolve(true)
  }

  @ReactMethod
  fun stop(promise: Promise) {
    // Only stop standard chat MediaPlayer / TTS playback.
    // Active Gemini Live Voice sessions manage their own lifecycle via
    // stopLiveMicStream() / stopLiveAudioPlayback() so navigating away from
    // AiChatScreen while minimized to the floating bubble NEVER kills the mic!
    stopPlaybackInternal()
    promise.resolve(true)
  }

  override fun invalidate() {
    stopPlaybackInternal()
    cancelRecordingInternal()
    stopLiveMicInternal()
    stopLiveAudioPlaybackInternal()
    releaseAllAudioFocusImmediately()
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
