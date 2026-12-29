package com.sobhy.financy

import android.app.Notification
import android.content.Context
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.ConcurrentHashMap

class BankNotificationListenerService : NotificationListenerService() {

  companion object {
    private const val TAG = "BankNotifListener"
    private const val DEDUP_WINDOW_MS = 10_000L

    // Exact package names mapped to canonical bank/fintech sender labels
    private val KNOWN_FINANCIAL_PACKAGES = mapOf(
      "com.egyptianbanks.instapay" to "INSTAPAY",
      "com.telda.app" to "TELDA",
      "com.klivvr.app" to "KLIVVR",
      "com.valu.app" to "VALU",
      "com.valu.customer" to "VALU",
      "com.fawry.myfawry" to "FAWRY",
      "com.vodafone.mcare" to "VODAFONE",
      "com.nbe.alahlymobile" to "NBE",
      "com.nbe.nbemobile" to "NBE",
      "com.cibeg.mobile" to "CIB",
      "com.cib.cibmobile" to "CIB",
      "com.banquemisr.bmonline" to "BANQUEMISR",
      "com.qnb.qnbalahli" to "QNB",
      "com.alexbank.mobile" to "ALEXBANK",
      "com.hsbc.hsbcegypt" to "HSBC",
      "com.orange.orangecash" to "ORANGE",
      "com.etisalat.cash" to "ETISALAT",
    )

    // Fallback keyword match on package names (never matches messaging/social/SMS apps)
    private val PACKAGE_KEYWORDS = listOf(
      "instapay" to "INSTAPAY",
      "telda" to "TELDA",
      "klivvr" to "KLIVVR",
      "myfawry" to "FAWRY",
      "alahly" to "NBE",
      "banquemisr" to "BANQUEMISR",
      "cibeg" to "CIB",
      "qnbalahli" to "QNB",
    )

    private val recentFingerprints = ConcurrentHashMap<String, Long>()
  }

  private fun resolveFinancialSender(pkg: String): String? {
    val lower = pkg.lowercase().trim()
    if (lower.isEmpty() || lower == packageName.lowercase()) return null

    KNOWN_FINANCIAL_PACKAGES[lower]?.let { return it }

    for ((kw, label) in PACKAGE_KEYWORDS) {
      if (lower.contains(kw)) return label
    }
    return null
  }

  private fun isDuplicate(fingerprint: String, now: Long): Boolean {
    val iter = recentFingerprints.entries.iterator()
    while (iter.hasNext()) {
      val entry = iter.next()
      if (now - entry.value > DEDUP_WINDOW_MS) {
        iter.remove()
      }
    }
    val prev = recentFingerprints[fingerprint]
    if (prev != null && now - prev <= DEDUP_WINDOW_MS) {
      return true
    }
    recentFingerprints[fingerprint] = now
    return false
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val pkg = sbn.packageName ?: return
    val senderLabel = resolveFinancialSender(pkg) ?: return

    val notification = sbn.notification ?: return
    // Ignore ongoing progress/service notifications and Android group summary wrappers
    if ((notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
    if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

    val extras = notification.extras ?: return
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
    val shortText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val mainText = if (bigText.isNotEmpty()) bigText else shortText

    val combinedBody = when {
      title.isNotEmpty() && mainText.isNotEmpty() -> {
        if (mainText.startsWith(title, ignoreCase = true)) mainText else "$title — $mainText"
      }
      mainText.isNotEmpty() -> mainText
      title.isNotEmpty() -> title
      else -> return
    }

    if (combinedBody.length < 4) return

    val now = System.currentTimeMillis()
    val fingerprint = "$pkg::${combinedBody.trim()}"
    if (isDuplicate(fingerprint, now)) return

    val bundle = Bundle().apply {
      putString("packageName", pkg)
      putString("appLabel", senderLabel)
      putString("title", title)
      putString("body", combinedBody)
      putDouble("timestamp", sbn.postTime.toDouble())
    }

    // 1. Emit foreground JS event if React Native is currently active.
    // emit() has no listener ack: with zero JS listeners (bootstrap not
    // done, SMS permission denied, listener stopped) it silently no-ops,
    // so headless must ALWAYS run too (mirrors SmsReceiver). JS raw-
    // fingerprint check-and-set collapses the double delivery.
    try {
      val app = applicationContext as? ReactApplication
      val reactContext = app?.reactHost?.currentReactContext
      if (reactContext != null && reactContext.hasActiveReactInstance()) {
        val map = Arguments.fromBundle(bundle)
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("onAppNotificationReceived", map)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Could not emit foreground app notification event: ${e.message}")
    }

    // 2. Always run HeadlessJsTask via ReactHost (Android 12+ safe!)
    runHeadlessTask(applicationContext, bundle)
  }

  private fun runHeadlessTask(context: Context, bundle: Bundle) {
    try {
      HeadlessJsTaskService.acquireWakeLockNow(context)
    } catch (_: Exception) {
    }

    val app = context.applicationContext as? ReactApplication ?: return
    val reactHost = app.reactHost ?: return

    UiThreadUtil.runOnUiThread {
      val currentContext = reactHost.currentReactContext
      if (currentContext != null) {
        startTaskOnContext(currentContext, bundle)
      } else {
        val listener = object : ReactInstanceEventListener {
          override fun onReactContextInitialized(reactContext: ReactContext) {
            reactHost.removeReactInstanceEventListener(this)
            startTaskOnContext(reactContext, bundle)
          }
        }
        reactHost.addReactInstanceEventListener(listener)
        reactHost.start()
      }
    }
  }

  private fun startTaskOnContext(reactContext: ReactContext, bundle: Bundle) {
    try {
      val taskConfig = HeadlessJsTaskConfig(
        "AppNotificationHeadlessTask",
        Arguments.fromBundle(bundle),
        15000,
        true
      )
      val headlessJsTaskContext = HeadlessJsTaskContext.getInstance(reactContext)
      var targetTaskId = -1
      val taskListener = object : HeadlessJsTaskEventListener {
        override fun onHeadlessJsTaskStart(taskId: Int) {}
        override fun onHeadlessJsTaskFinish(taskId: Int) {
          if (taskId == targetTaskId) {
            headlessJsTaskContext.removeTaskEventListener(this)
          }
        }
      }
      headlessJsTaskContext.addTaskEventListener(taskListener)
      UiThreadUtil.runOnUiThread {
        try {
          targetTaskId = headlessJsTaskContext.startTask(taskConfig)
        } catch (e: Exception) {
          Log.e(TAG, "Failed to start AppNotificationHeadlessTask", e)
          headlessJsTaskContext.removeTaskEventListener(taskListener)
        }
      }
    } catch (e: Exception) {
      Log.e(TAG, "Error starting AppNotificationHeadlessTask", e)
    }
  }
}
