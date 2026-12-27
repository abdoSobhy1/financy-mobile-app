package com.sobhy.financy

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.io.FileOutputStream

data class CapturedExternalIntent(
  val kind: String,
  val text: String? = null,
  val uri: String? = null,
  val url: String? = null
)

class ShareIntentModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val TAG = "ShareIntentModule"
    private const val MAX_IMAGE_BYTES = 12 * 1024 * 1024
    @Volatile
    private var pendingIntent: CapturedExternalIntent? = null

    fun captureIntent(context: Context, intent: Intent?) {
      if (intent == null) return
      val parsed = parseIntent(context, intent) ?: return
      pendingIntent = parsed
      emitIfActive(context, parsed)
    }

    private fun parseIntent(context: Context, intent: Intent): CapturedExternalIntent? {
      val action = intent.action ?: return null
      val type = intent.type ?: ""

      if (action == Intent.ACTION_SEND) {
        if (type.startsWith("text/")) {
          val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
          if (!sharedText.isNullOrBlank()) {
            return CapturedExternalIntent(kind = "text", text = sharedText.take(4000))
          }
          return null
        }
        if (type.startsWith("image/")) {
          val streamUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
          } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
          }
          val cachedPath = streamUri?.let { copyUriToCache(context, it) }
          if (!cachedPath.isNullOrBlank()) {
            return CapturedExternalIntent(kind = "image", uri = "file://$cachedPath")
          }
          return null
        }
      }

      if (action == Intent.ACTION_VIEW) {
        val data = intent.data?.toString()
        if (!data.isNullOrBlank() && data.startsWith("financy://", ignoreCase = true)) {
          return CapturedExternalIntent(kind = "deeplink", url = data)
        }
      }

      return null
    }

    private fun copyUriToCache(context: Context, uri: Uri): String? {
      return try {
        val input = context.contentResolver.openInputStream(uri) ?: return null
        val outFile = File(context.cacheDir, "shared_receipt_${System.currentTimeMillis()}.jpg")
        input.use { stream ->
          FileOutputStream(outFile).use { out ->
            val buffer = ByteArray(16 * 1024)
            var total = 0
            while (true) {
              val read = stream.read(buffer)
              if (read <= 0) break
              total += read
              if (total > MAX_IMAGE_BYTES) {
                outFile.delete()
                return null
              }
              out.write(buffer, 0, read)
            }
          }
        }
        outFile.absolutePath
      } catch (e: Exception) {
        Log.w(TAG, "Failed to read shared image URI: ${e.message}")
        null
      }
    }

    private fun toWritableMap(item: CapturedExternalIntent): WritableMap {
      return Arguments.createMap().apply {
        putString("kind", item.kind)
        if (item.text != null) putString("text", item.text)
        if (item.uri != null) putString("uri", item.uri)
        if (item.url != null) putString("url", item.url)
      }
    }

    private fun emitIfActive(context: Context, item: CapturedExternalIntent) {
      try {
        val app = context.applicationContext as? ReactApplication
        val reactContext = app?.reactHost?.currentReactContext
        if (reactContext != null && reactContext.hasActiveReactInstance()) {
          reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("onFinancyExternalIntent", toWritableMap(item))
          pendingIntent = null
        }
      } catch (e: Exception) {
        Log.w(TAG, "Deferred external intent until JS ready: ${e.message}")
      }
    }
  }

  override fun getName(): String = "ShareIntentModule"

  @ReactMethod
  fun consumeInitialIntent(promise: Promise) {
    val item = pendingIntent
    pendingIntent = null
    if (item == null) {
      promise.resolve(null)
    } else {
      promise.resolve(toWritableMap(item))
    }
  }
}

class ShareIntentPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(ShareIntentModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
