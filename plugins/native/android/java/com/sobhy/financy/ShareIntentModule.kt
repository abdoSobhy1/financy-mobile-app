package com.sobhy.financy

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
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
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

data class CapturedExternalIntent(
  val kind: String, // "text" | "image" | "deeplink"
  val text: String? = null,
  val uri: String? = null,
  val url: String? = null,
)

class ShareIntentModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val TAG = "ShareIntentModule"
    private const val MAX_IMAGE_BYTES = 12 * 1024 * 1024 // 12 MB safety cap
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private val pendingIntent = AtomicReference<CapturedExternalIntent?>(null)

    @Volatile
    private var jsListenerReady: Boolean = false

    fun captureIntent(context: Context, intent: Intent?) {
      if (intent == null) return
      if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return

      val action = intent.action ?: return
      val type = intent.type ?: ""

      if (action == Intent.ACTION_SEND && type.startsWith("image/")) {
        val streamUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
          @Suppress("DEPRECATION")
          intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
        if (streamUri == null) return
        val appCtx = context.applicationContext
        // Offload ContentProvider streaming off the UI thread to avoid ANRs
        ioExecutor.execute {
          val cachedPath = copyContentImageToCache(appCtx, streamUri)
          if (!cachedPath.isNullOrBlank()) {
            val captured = CapturedExternalIntent(kind = "image", uri = "file://$cachedPath")
            pendingIntent.set(captured)
            emitIfListenerReady(appCtx)
          }
        }
        return
      }

      val parsed = parseSyncIntent(action, type, intent) ?: return
      pendingIntent.set(parsed)
      emitIfListenerReady(context.applicationContext)
    }

    private fun parseSyncIntent(
      action: String,
      type: String,
      intent: Intent
    ): CapturedExternalIntent? {
      if (action == Intent.ACTION_SEND && type.startsWith("text/")) {
        val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
        if (!sharedText.isNullOrBlank()) {
          return CapturedExternalIntent(kind = "text", text = sharedText.take(4000))
        }
        return null
      }

      if (action == Intent.ACTION_VIEW) {
        val data = intent.data?.toString()
        if (!data.isNullOrBlank() && data.startsWith("financy://", ignoreCase = true)) {
          return CapturedExternalIntent(kind = "deeplink", url = data)
        }
      }

      return null
    }

    /**
     * Strictly accepts external `content://` image URIs only (never `file://` or own-package
     * authorities), enforces a 12 MB cap, and verifies decoded image headers.
     */
    private fun copyContentImageToCache(context: Context, uri: Uri): String? {
      if (!ContentResolver.SCHEME_CONTENT.equals(uri.scheme, ignoreCase = true)) {
        Log.w(TAG, "Rejected non-content shared URI scheme: ${uri.scheme}")
        return null
      }
      val authority = uri.authority ?: ""
      if (authority.startsWith(context.packageName, ignoreCase = true)) {
        Log.w(TAG, "Rejected internal authority shared URI: $authority")
        return null
      }

      val outFile = File(context.cacheDir, "shared_receipt_${System.currentTimeMillis()}.img")
      return try {
        val input = context.contentResolver.openInputStream(uri) ?: return null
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
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(outFile.absolutePath, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
          outFile.delete()
          Log.w(TAG, "Rejected shared file that is not a valid image")
          return null
        }
        outFile.absolutePath
      } catch (e: Exception) {
        outFile.delete()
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

    /**
     * Atomically consumes and emits the pending intent exactly once when JS is ready.
     * Prevents replay on JS reload and prevents double-delivery across concurrent threads.
     */
    private fun emitIfListenerReady(context: Context) {
      if (!jsListenerReady) return
      val item = pendingIntent.getAndSet(null) ?: return
      try {
        val app = context.applicationContext as? ReactApplication
        val reactContext = app?.reactHost?.currentReactContext
        if (reactContext != null && reactContext.hasActiveReactInstance()) {
          reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("onFinancyExternalIntent", toWritableMap(item))
        } else {
          // ReactContext not ready yet; restore only if no newer intent arrived
          pendingIntent.compareAndSet(null, item)
        }
      } catch (e: Exception) {
        pendingIntent.compareAndSet(null, item)
        Log.w(TAG, "Deferred external intent until JS ready: ${e.message}")
      }
    }
  }

  override fun getName(): String = "ShareIntentModule"

  override fun invalidate() {
    super.invalidate()
    jsListenerReady = false
  }

  @ReactMethod
  fun markListenerReady() {
    jsListenerReady = true
    emitIfListenerReady(reactContext)
  }

  @ReactMethod
  fun consumeInitialIntent(promise: Promise) {
    jsListenerReady = true
    val item = pendingIntent.getAndSet(null)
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
