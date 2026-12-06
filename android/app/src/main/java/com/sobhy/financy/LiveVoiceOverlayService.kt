package com.sobhy.financy

import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import androidx.core.app.NotificationCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

data class OverlayThemeColors(
  val primary: Int = Color.parseColor("#6DD5A8"),
  val onPrimary: Int = Color.parseColor("#003824"),
  val primaryContainer: Int = Color.parseColor("#005236"),
  val tertiary: Int = Color.parseColor("#A4CDD9"),
  val surface: Int = Color.parseColor("#111715"),
  val surfaceVariant: Int = Color.parseColor("#1C2622"),
  val onSurface: Int = Color.parseColor("#E2E8E4"),
  val onSurfaceVariant: Int = Color.parseColor("#BFC9C2"),
  val background: Int = Color.parseColor("#0A0F0D"),
  val outlineVariant: Int = Color.parseColor("#3F4944"),
  val error: Int = Color.parseColor("#FFB4AB"),
  val onError: Int = Color.parseColor("#690005"),
  val errorContainer: Int = Color.parseColor("#93000A"),
  val onErrorContainer: Int = Color.parseColor("#FFDAD6"),
  val isDark: Boolean = true
)

class LiveVoiceOverlayService : Service() {

  companion object {
    const val CHANNEL_ID = "financy_live_voice_channel"
    const val NOTIF_ID = 49102

    const val ACTION_START_FOREGROUND = "com.sobhy.financy.LIVE_START_FG"
    const val ACTION_SHOW_OVERLAY = "com.sobhy.financy.LIVE_SHOW_OVERLAY"
    const val ACTION_UPDATE = "com.sobhy.financy.LIVE_UPDATE"
    const val ACTION_HIDE_OVERLAY = "com.sobhy.financy.LIVE_HIDE_OVERLAY"
    const val ACTION_STOP_ALL = "com.sobhy.financy.LIVE_STOP_ALL"

    const val EXTRA_STATUS = "status"
    const val EXTRA_MUTED = "muted"
    const val EXTRA_LEVEL = "level"
    const val EXTRA_PENDING_COUNT = "pendingCount"

    const val EXTRA_THEME_PRIMARY = "theme_primary"
    const val EXTRA_THEME_ON_PRIMARY = "theme_onPrimary"
    const val EXTRA_THEME_PRIMARY_CONTAINER = "theme_primaryContainer"
    const val EXTRA_THEME_TERTIARY = "theme_tertiary"
    const val EXTRA_THEME_SURFACE = "theme_surface"
    const val EXTRA_THEME_SURFACE_VARIANT = "theme_surfaceVariant"
    const val EXTRA_THEME_ON_SURFACE = "theme_onSurface"
    const val EXTRA_THEME_ON_SURFACE_VARIANT = "theme_onSurfaceVariant"
    const val EXTRA_THEME_BACKGROUND = "theme_background"
    const val EXTRA_THEME_OUTLINE_VARIANT = "theme_outlineVariant"
    const val EXTRA_THEME_ERROR = "theme_error"
    const val EXTRA_THEME_ON_ERROR = "theme_onError"
    const val EXTRA_THEME_ERROR_CONTAINER = "theme_errorContainer"
    const val EXTRA_THEME_ON_ERROR_CONTAINER = "theme_onErrorContainer"
    const val EXTRA_THEME_IS_DARK = "theme_isDark"
  }

  private var windowManager: WindowManager? = null
  private var orbView: MaterialYouOrbView? = null
  private var orbParams: WindowManager.LayoutParams? = null

  private var dismissView: DismissTargetView? = null
  private var dismissParams: WindowManager.LayoutParams? = null

  private var dockView: MaterialYouBottomDockView? = null
  private var dockParams: WindowManager.LayoutParams? = null

  private var isOverlayVisible = false
  private var isDockOpen = false
  private var isInForeground = false
  private var wakeLock: PowerManager.WakeLock? = null
  private var currentStatus = "listening"
  private var currentMuted = false
  private var currentLevel = 0f
  private var currentPendingCount = 0
  private var currentTheme = OverlayThemeColors()

  private var lastOrbX = 0
  private var lastOrbY = 0
  private var hasSavedOrbPos = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    windowManager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    ensureNotificationChannel()
  }

  private fun parseColorOrDefault(raw: String?, fallback: Int): Int {
    if (raw.isNullOrBlank()) return fallback
    return try {
      Color.parseColor(raw.trim())
    } catch (_: Exception) {
      fallback
    }
  }

  private fun applyThemeFromIntent(intent: Intent) {
    if (!intent.hasExtra(EXTRA_THEME_PRIMARY) && !intent.hasExtra(EXTRA_THEME_SURFACE)) return
    currentTheme = OverlayThemeColors(
      primary = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_PRIMARY), currentTheme.primary),
      onPrimary = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ON_PRIMARY), currentTheme.onPrimary),
      primaryContainer = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_PRIMARY_CONTAINER), currentTheme.primaryContainer),
      tertiary = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_TERTIARY), currentTheme.tertiary),
      surface = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_SURFACE), currentTheme.surface),
      surfaceVariant = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_SURFACE_VARIANT), currentTheme.surfaceVariant),
      onSurface = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ON_SURFACE), currentTheme.onSurface),
      onSurfaceVariant = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ON_SURFACE_VARIANT), currentTheme.onSurfaceVariant),
      background = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_BACKGROUND), currentTheme.background),
      outlineVariant = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_OUTLINE_VARIANT), currentTheme.outlineVariant),
      error = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ERROR), currentTheme.error),
      onError = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ON_ERROR), currentTheme.onError),
      errorContainer = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ERROR_CONTAINER), currentTheme.errorContainer),
      onErrorContainer = parseColorOrDefault(intent.getStringExtra(EXTRA_THEME_ON_ERROR_CONTAINER), currentTheme.onErrorContainer),
      isDark = intent.getBooleanExtra(EXTRA_THEME_IS_DARK, currentTheme.isDark)
    )
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Financy AI Live Voice",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "Keeps Live Voice active while you switch apps"
          setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
      }
    }
  }

  private fun buildForegroundNotification(): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
    }
    val openPending = PendingIntent.getActivity(
      this,
      0,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val statusText = when {
      currentPendingCount > 0 -> "$currentPendingCount action(s) waiting to confirm"
      currentStatus == "paused" -> "Paused — tap bubble to resume"
      currentStatus == "speaking" -> "Financy AI is speaking..."
      currentMuted -> "Mic muted"
      else -> "Listening live in background"
    }

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("Financy AI Live")
      .setContentText(statusText)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(openPending)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
  }

  private fun acquireWakeLock() {
    try {
      if (wakeLock?.isHeld == true) return
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Financy:LiveVoiceWakeLock")
      lock.setReferenceCounted(false)
      lock.acquire(60 * 60 * 1000L) // max 60 min safety cap
      wakeLock = lock
    } catch (_: Exception) {
    }
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Exception) {
    }
    wakeLock = null
  }

  private fun startInForeground() {
    if (isInForeground) {
      updateNotification()
      return
    }
    val notification = buildForegroundNotification()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIF_ID, notification)
      }
      isInForeground = true
    } catch (_: Exception) {
      try {
        startForeground(NOTIF_ID, notification)
        isInForeground = true
      } catch (_: Exception) {
      }
    }
  }

  private fun updateNotification() {
    try {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      nm?.notify(NOTIF_ID, buildForegroundNotification())
    } catch (_: Exception) {
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START_FOREGROUND

    if (intent != null) {
      intent.getStringExtra(EXTRA_STATUS)?.let { currentStatus = it }
      if (intent.hasExtra(EXTRA_MUTED)) currentMuted = intent.getBooleanExtra(EXTRA_MUTED, currentMuted)
      if (intent.hasExtra(EXTRA_LEVEL)) currentLevel = intent.getFloatExtra(EXTRA_LEVEL, currentLevel)
      if (intent.hasExtra(EXTRA_PENDING_COUNT)) {
        currentPendingCount = intent.getIntExtra(EXTRA_PENDING_COUNT, currentPendingCount)
      }
      applyThemeFromIntent(intent)
    }

    when (action) {
      ACTION_START_FOREGROUND -> {
        startInForeground()
        acquireWakeLock()
      }
      ACTION_SHOW_OVERLAY -> {
        if (!isInForeground) {
          startInForeground()
        } else {
          updateNotification()
        }
        acquireWakeLock()
        isOverlayVisible = true
        isDockOpen = false
        showOrbOverlay()
      }
      ACTION_UPDATE -> {
        updateNotification()
        orbView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)
        dockView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)
        dismissView?.updateTheme(currentTheme)
      }
      ACTION_HIDE_OVERLAY -> {
        isOverlayVisible = false
        isDockOpen = false
        removeAllOverlayViews()
      }
      ACTION_STOP_ALL -> {
        isOverlayVisible = false
        isDockOpen = false
        isInForeground = false
        releaseWakeLock()
        removeAllOverlayViews()
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
          } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
          }
        } catch (_: Exception) {
        }
        stopSelf()
      }
    }

    return START_NOT_STICKY
  }

  private fun overlayWindowType(): Int {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }
  }

  private fun canDraw(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      Settings.canDrawOverlays(this)
    } else {
      true
    }
  }

  private fun vibrateSubtle() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        vm?.defaultVibrator?.vibrate(VibrationEffect.createOneShot(14, VibrationEffect.DEFAULT_AMPLITUDE))
      } else {
        @Suppress("DEPRECATION")
        val vib = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vib?.vibrate(VibrationEffect.createOneShot(14, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
          @Suppress("DEPRECATION")
          vib?.vibrate(14)
        }
      }
    } catch (_: Exception) {
    }
  }

  private fun showOrbOverlay() {
    if (!canDraw()) return
    val wm = windowManager ?: return

    removeDockView()
    removeDismissView()

    if (orbView != null) {
      orbView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)
      return
    }

    val dm = resources.displayMetrics
    val density = dm.density
    val winSize = (104 * density).toInt()
    val edgeMargin = (4 * density).toInt()

    val startX = if (hasSavedOrbPos) lastOrbX else dm.widthPixels - winSize - edgeMargin
    val startY = if (hasSavedOrbPos) lastOrbY else (dm.heightPixels * 0.44f).toInt()

    val params = WindowManager.LayoutParams(
      winSize,
      winSize,
      overlayWindowType(),
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = startX
      y = startY
    }

    val view = MaterialYouOrbView(this)
    view.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)
    attachOrbTouchHandler(view, params, dm.widthPixels, dm.heightPixels, density)

    try {
      wm.addView(view, params)
      orbView = view
      orbParams = params
    } catch (_: Exception) {
    }
  }

  private fun showDismissTarget() {
    if (!canDraw() || dismissView != null) return
    val wm = windowManager ?: return
    val density = resources.displayMetrics.density
    val sizePx = (96 * density).toInt()

    val params = WindowManager.LayoutParams(
      sizePx,
      sizePx,
      overlayWindowType(),
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
      y = (56 * density).toInt()
    }

    val view = DismissTargetView(this)
    view.updateTheme(currentTheme)

    try {
      wm.addView(view, params)
      dismissView = view
      dismissParams = params
    } catch (_: Exception) {
    }
  }

  private fun removeDismissView() {
    val view = dismissView ?: return
    try {
      windowManager?.removeView(view)
    } catch (_: Exception) {
    }
    dismissView = null
    dismissParams = null
  }

  private fun openBottomDock() {
    if (!canDraw() || !isOverlayVisible) return
    val wm = windowManager ?: return

    isDockOpen = true
    removeOrbView()
    removeDismissView()

    if (dockView != null) {
      dockView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)
      return
    }

    val dm = resources.displayMetrics
    val density = dm.density
    val widthPx = min(dm.widthPixels - (16 * density).toInt(), (360 * density).toInt())
    val heightPx = (112 * density).toInt()

    val params = WindowManager.LayoutParams(
      widthPx,
      heightPx,
      overlayWindowType(),
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
      y = (22 * density).toInt()
    }

    val view = MaterialYouBottomDockView(
      context = this,
      onExpand = {
        bringAppToFrontAndExpand()
      },
      onCenterPillTap = {
        when {
          currentStatus == "paused" -> emitOverlayAction("resume")
          currentMuted -> emitOverlayAction("toggleMute")
          currentStatus == "speaking" -> emitOverlayAction("interrupt")
          else -> bringAppToFrontAndExpand()
        }
      },
      onMuteOrResumeTap = {
        if (currentStatus == "paused") {
          emitOverlayAction("resume")
        } else {
          emitOverlayAction("toggleMute")
        }
      },
      onCollapseToOrb = {
        collapseDockToOrb()
      }
    )
    view.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount, currentTheme)

    try {
      wm.addView(view, params)
      dockView = view
      dockParams = params
    } catch (_: Exception) {
    }
  }

  private fun collapseDockToOrb() {
    if (!isDockOpen) return
    isDockOpen = false
    removeDockView()
    if (isOverlayVisible) {
      showOrbOverlay()
    }
  }

  private fun removeOrbView() {
    val view = orbView ?: return
    view.stopAnimation()
    try {
      windowManager?.removeView(view)
    } catch (_: Exception) {
    }
    orbView = null
    orbParams = null
  }

  private fun removeDockView() {
    val view = dockView ?: return
    view.stopAnimation()
    try {
      windowManager?.removeView(view)
    } catch (_: Exception) {
    }
    dockView = null
    dockParams = null
  }

  private fun removeAllOverlayViews() {
    removeOrbView()
    removeDismissView()
    removeDockView()
  }

  private fun attachOrbTouchHandler(
    view: MaterialYouOrbView,
    params: WindowManager.LayoutParams,
    screenWidth: Int,
    screenHeight: Int,
    density: Float
  ) {
    val dragThresholdPx = 7f * density
    val edgeMarginPx = (10 * density).toInt()
    val topMarginPx = (36 * density).toInt()
    val bottomMarginPx = (48 * density).toInt()
    val dismissHitRadiusPx = 74f * density

    var startX = 0
    var startY = 0
    var downRawX = 0f
    var downRawY = 0f
    var isDragging = false
    var isOverDismiss = false

    fun checkDismissZone(orbX: Int, orbY: Int): Boolean {
      val orbCx = orbX + params.width / 2f
      val orbCy = orbY + params.height / 2f
      val targetCx = screenWidth / 2f
      val targetCy = screenHeight - (56f + 48f) * density
      return hypot(orbCx - targetCx, orbCy - targetCy) <= dismissHitRadiusPx
    }

    view.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          startX = params.x
          startY = params.y
          downRawX = event.rawX
          downRawY = event.rawY
          isDragging = false
          isOverDismiss = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downRawX
          val dy = event.rawY - downRawY
          if (!isDragging && hypot(dx, dy) > dragThresholdPx) {
            isDragging = true
            showDismissTarget()
          }
          if (isDragging) {
            val maxX = max(edgeMarginPx, screenWidth - params.width - edgeMarginPx)
            val maxY = max(topMarginPx, screenHeight - params.height - bottomMarginPx)
            params.x = min(maxX, max(edgeMarginPx, startX + dx.toInt()))
            params.y = min(maxY, max(topMarginPx, startY + dy.toInt()))
            lastOrbX = params.x
            lastOrbY = params.y
            hasSavedOrbPos = true
            try {
              windowManager?.updateViewLayout(view, params)
            } catch (_: Exception) {
            }

            val overNow = checkDismissZone(params.x, params.y)
            if (overNow != isOverDismiss) {
              isOverDismiss = overNow
              dismissView?.setTargetHovered(overNow)
              view.setDismissHover(overNow)
              if (overNow) vibrateSubtle()
            }
          }
          true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          val wasDragging = isDragging
          val droppedOnDismiss = isOverDismiss
          isDragging = false
          isOverDismiss = false
          view.setDismissHover(false)
          removeDismissView()

          if (!wasDragging) {
            // Tap on circular orb -> open compact Material You floating bottom dock
            openBottomDock()
          } else if (droppedOnDismiss) {
            // Dropped onto X target -> end Live call
            emitOverlayAction("end")
            removeAllOverlayViews()
          } else {
            // Snap cleanly to nearest left/right edge
            val maxX = max(edgeMarginPx, screenWidth - params.width - edgeMarginPx)
            val snapX = if (params.x + params.width / 2 < screenWidth / 2) edgeMarginPx else maxX
            val fromX = params.x
            lastOrbX = snapX
            lastOrbY = params.y
            hasSavedOrbPos = true
            ValueAnimator.ofInt(fromX, snapX).apply {
              duration = 210L
              addUpdateListener { anim ->
                params.x = anim.animatedValue as Int
                try {
                  if (orbView === view) {
                    windowManager?.updateViewLayout(view, params)
                  }
                } catch (_: Exception) {
                }
              }
              start()
            }
          }
          true
        }
        else -> false
      }
    }
  }

  private fun bringAppToFrontAndExpand() {
    emitOverlayAction("expand")
    try {
      val launch = Intent(this, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      }
      startActivity(launch)
    } catch (_: Exception) {
    }
  }

  private fun emitOverlayAction(actionName: String) {
    try {
      val reactApp = application as? ReactApplication ?: return
      val reactContext = reactApp.reactNativeHost.reactInstanceManager.currentReactContext ?: return
      val payload = Arguments.createMap().apply {
        putString("action", actionName)
      }
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("onLiveOverlayAction", payload)
    } catch (_: Exception) {
    }
  }

  override fun onDestroy() {
    isInForeground = false
    releaseWakeLock()
    removeAllOverlayViews()
    super.onDestroy()
  }
}

private fun colorWithAlpha(color: Int, alpha: Int): Int {
  return Color.argb(alpha.coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))
}

private const val SMOKE_AGSL_SHADER = """
uniform float u_time;
uniform float u_audio;
uniform float u_saturation;
uniform float2 u_resolution;
uniform float2 u_origin;
uniform float3 u_colDeep;
uniform float3 u_colMid;
uniform float3 u_colAccent;
uniform float3 u_colWisp;

float hash(float2 p) {
  p = fract(p * float2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(float2 p) {
  float2 i = floor(p);
  float2 f = fract(p);
  float2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + float2(1.0, 0.0));
  float c = hash(i + float2(0.0, 1.0));
  float d = hash(i + float2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(float2 p) {
  float value = 0.0;
  float amp = 0.52;
  float2x2 rot = float2x2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    value += amp * noise(p);
    p = rot * p * 2.02 + float2(1.7, 9.2);
    amp *= 0.5;
  }
  return value;
}

half4 main(float2 fragCoord) {
  float2 localCoord = fragCoord - u_origin;
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  float2 p = (localCoord - 0.5 * u_resolution) / minDim;
  float2 normPos = (localCoord - 0.5 * u_resolution) / max(float2(1.0), 0.5 * u_resolution);
  float radial = length(normPos);

  float t = u_time;
  float audio = clamp(u_audio, 0.0, 1.0);
  float scale = 2.6 - audio * 0.38;
  float2 st = p * scale;

  float2 q = float2(
    fbm(st + float2(t * 0.28, -t * 0.19)),
    fbm(st + float2(5.2, 1.3) + float2(-t * 0.22, t * 0.26))
  );

  float warpAmp = 1.65 + audio * 0.88;
  float2 r = float2(
    fbm(st + warpAmp * q + float2(1.7, 9.2) + float2(t * 0.37, t * 0.16)),
    fbm(st + warpAmp * q + float2(8.3, 2.8) + float2(-t * 0.31, -t * 0.24))
  );

  float density = fbm(st + (1.85 + audio * 0.68) * r);
  float smoke = smoothstep(0.16, 0.88, density);
  float curlStrength = smoothstep(0.28, 0.94, length(r));
  float wisps = pow(clamp(density * 1.16, 0.001, 1.0), 2.55) * curlStrength;
  float tendril = smoothstep(0.42, 0.88, abs(q.x - r.y) * 1.55) * (0.42 + audio * 0.58);

  float3 obsidian = float3(0.03, 0.04, 0.09);
  float3 col = mix(obsidian, u_colDeep, smoothstep(0.04, 0.60, smoke));
  col = mix(col, u_colMid, smoothstep(0.30, 0.82, smoke * (0.64 + 0.54 * q.x)));
  col = mix(col, u_colAccent, smoothstep(0.26, 0.84, r.y * smoke) * (0.66 + audio * 0.34));
  col += u_colWisp * (wisps * (0.58 + audio * 0.52) + tendril * 0.30);

  float fresnel = pow(clamp(radial, 0.001, 1.0), 3.1) * smoothstep(1.06, 0.72, radial);
  float3 rimCol = mix(u_colMid, u_colWisp, 0.45);
  col += rimCol * fresnel * (0.38 + audio * 0.36);

  float vignette = smoothstep(1.08, 0.34, radial);
  col *= mix(0.40, 1.0, vignette);
  col *= 0.94 + audio * 0.26;

  float luma = dot(col, float3(0.299, 0.587, 0.114));
  col = mix(float3(luma), col, u_saturation);

  col = clamp(col, 0.0, 1.0);
  return half4(col, 1.0);
}
"""

private fun mixRgbChannel(a: Float, b: Float, t: Float): Float = a + (b - a) * t

/**
 * 60fps Hardware AGSL Smoke Orb (API 33+ RuntimeShader, Canvas fallback on older Android)
 */
private class MaterialYouOrbView(context: Context) : View(context) {
  private val density = context.resources.displayMetrics.density
  private var status = "listening"
  private var isMuted = false
  private var micLevel = 0f
  private var smoothLevel = 0.2f
  private var pendingCount = 0
  private var theme = OverlayThemeColors()
  private var phase = 0f
  private var smokePhase = 0f
  private var cadenceClock = 0f
  private var currentSpeed = 0.55f
  private var currentSaturation = 0.85f
  private var lastFrameMs = SystemClock.uptimeMillis()
  private var isDismissHover = false
  private val runtimeShader: RuntimeShader? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
    try {
      RuntimeShader(SMOKE_AGSL_SHADER)
    } catch (_: Exception) {
      null
    }
  } else {
    null
  }

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val badgeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    textSize = 10f * density
  }
  private val clipPath = Path()

  private var animator: ValueAnimator? = null

  init {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      setLayerType(LAYER_TYPE_SOFTWARE, null)
    }
    startAnimation()
  }

  fun updateState(
    status: String,
    muted: Boolean,
    level: Float,
    pending: Int,
    themeColors: OverlayThemeColors
  ) {
    this.status = status
    this.isMuted = muted
    this.micLevel = level.coerceIn(0f, 1f)
    this.pendingCount = pending
    this.theme = themeColors
    postInvalidate()
  }

  fun setDismissHover(hovered: Boolean) {
    if (isDismissHover != hovered) {
      isDismissHover = hovered
      postInvalidate()
    }
  }

  private fun startAnimation() {
    animator?.cancel()
    lastFrameMs = SystemClock.uptimeMillis()
    animator = ValueAnimator.ofFloat(0f, 360f).apply {
      duration = 3200L
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener { anim ->
        val nowMs = SystemClock.uptimeMillis()
        val dtSec = ((nowMs - lastFrameMs).coerceIn(1L, 50L)) / 1000f
        lastFrameMs = nowMs
        phase = anim.animatedValue as Float
        cadenceClock += dtSec

        val targetSpeed = when {
          status == "paused" || status == "idle" -> 0.25f
          status == "thinking" || status == "connecting" -> 1.10f
          status == "speaking" -> 0.75f
          status == "error" -> 0.45f
          isMuted -> 0.30f
          else -> 0.55f
        }
        val targetSat = when {
          status == "paused" || status == "idle" -> 0.25f
          status == "thinking" || status == "connecting" -> 1.15f
          status == "speaking" -> 1.00f
          status == "error" -> 0.95f
          isMuted -> 0.36f
          else -> 0.85f
        }
        val lerpStep = min(1f, dtSec * 4.5f)
        currentSpeed += (targetSpeed - currentSpeed) * lerpStep
        currentSaturation += (targetSat - currentSaturation) * lerpStep
        smokePhase += dtSec * currentSpeed

        val targetLevel = when {
          status == "paused" || status == "idle" -> 0.08f + 0.04f * sin(cadenceClock * 1.4f)
          status == "speaking" -> (0.52f + 0.22f * sin(cadenceClock * 5.2f) + 0.14f * sin(cadenceClock * 8.7f + 1.3f)).coerceIn(0.18f, 1f)
          status == "thinking" || status == "connecting" -> 0.54f
          isMuted -> 0.08f
          else -> max(0.16f, micLevel)
        }
        smoothLevel += (targetLevel - smoothLevel) * min(1f, dtSec * 12f)
        invalidate()
      }
      start()
    }
  }

  fun stopAnimation() {
    animator?.cancel()
    animator = null
  }

  override fun onDetachedFromWindow() {
    stopAnimation()
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return

    val cx = w / 2f
    val cy = h / 2f
    val baseRadius = 31f * density
    val scaleFactor = if (isDismissHover) 0.84f else 1f + smoothLevel * 0.055f
    val r = baseRadius * scaleFactor

    // Soft unclipped 360° ambient Material You radial aura (fits cleanly inside 104dp window!)
    val auraRadius = r * (1.46f + smoothLevel * 0.14f)
    paint.reset()
    paint.isAntiAlias = true
    val auraColorPrimary = if (status == "error") theme.error else if (status == "paused") theme.onSurfaceVariant else theme.primary
    val auraColorSecondary = if (status == "error") theme.errorContainer else if (status == "paused") theme.outlineVariant else theme.tertiary
    val auraAlpha1 = if (status == "paused") 46 else (120 + (smoothLevel * 65).toInt()).coerceAtMost(185)
    val auraAlpha2 = if (status == "paused") 18 else (52 + (smoothLevel * 30).toInt()).coerceAtMost(85)
    paint.shader = RadialGradient(
      cx,
      cy,
      max(1f, auraRadius),
      intArrayOf(
        colorWithAlpha(auraColorPrimary, auraAlpha1),
        colorWithAlpha(auraColorSecondary, auraAlpha2),
        colorWithAlpha(auraColorPrimary, 14),
        Color.TRANSPARENT
      ),
      floatArrayOf(0.42f, 0.70f, 0.88f, 1f),
      Shader.TileMode.CLAMP
    )
    canvas.drawCircle(cx, cy, auraRadius, paint)

    // Clip to perfect circular orb
    canvas.save()
    clipPath.reset()
    clipPath.addCircle(cx, cy, r, Path.Direction.CW)
    canvas.clipPath(clipPath)

    val isPaused = status == "paused" || status == "idle"
    val isError = status == "error"

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && runtimeShader != null) {
      val pr = Color.red(theme.primary) / 255f
      val pg = Color.green(theme.primary) / 255f
      val pb = Color.blue(theme.primary) / 255f
      val tr = Color.red(theme.tertiary) / 255f
      val tg = Color.green(theme.tertiary) / 255f
      val tb = Color.blue(theme.tertiary) / 255f
      val er = Color.red(theme.error) / 255f
      val eg = Color.green(theme.error) / 255f
      val eb = Color.blue(theme.error) / 255f

      val deep: FloatArray
      val mid: FloatArray
      val accent: FloatArray
      val wisp: FloatArray
      when {
        isError -> {
          deep = floatArrayOf(mixRgbChannel(0.22f, er, 0.35f), mixRgbChannel(0.05f, eg, 0.35f), mixRgbChannel(0.08f, eb, 0.35f))
          mid = floatArrayOf(er, eg, eb)
          accent = floatArrayOf(0.95f, 0.45f, 0.36f)
          wisp = floatArrayOf(1.0f, 0.82f, 0.80f)
        }
        status == "thinking" || status == "connecting" -> {
          deep = floatArrayOf(mixRgbChannel(0.14f, tr, 0.30f), mixRgbChannel(0.07f, tg, 0.30f), mixRgbChannel(0.34f, tb, 0.30f))
          mid = floatArrayOf(mixRgbChannel(0.52f, tr, 0.35f), mixRgbChannel(0.22f, tg, 0.35f), mixRgbChannel(0.94f, tb, 0.35f))
          accent = floatArrayOf(mixRgbChannel(0.16f, pr, 0.45f), mixRgbChannel(0.84f, pg, 0.45f), mixRgbChannel(0.96f, pb, 0.45f))
          wisp = floatArrayOf(mixRgbChannel(0.92f, pr, 0.25f), mixRgbChannel(0.72f, pg, 0.25f), mixRgbChannel(1.0f, pb, 0.25f))
        }
        isPaused || isMuted -> {
          deep = floatArrayOf(mixRgbChannel(0.08f, pr, 0.18f), mixRgbChannel(0.11f, pg, 0.18f), mixRgbChannel(0.24f, pb, 0.18f))
          mid = floatArrayOf(mixRgbChannel(0.24f, pr, 0.30f), mixRgbChannel(0.36f, pg, 0.30f), mixRgbChannel(0.58f, pb, 0.30f))
          accent = floatArrayOf(mixRgbChannel(0.34f, tr, 0.25f), mixRgbChannel(0.32f, tg, 0.25f), mixRgbChannel(0.56f, tb, 0.25f))
          wisp = floatArrayOf(0.74f, 0.82f, 0.94f)
        }
        else -> {
          deep = floatArrayOf(mixRgbChannel(0.07f, pr, 0.26f), mixRgbChannel(0.13f, pg, 0.26f), mixRgbChannel(0.32f, pb, 0.26f))
          mid = floatArrayOf(mixRgbChannel(0.13f, pr, 0.55f), mixRgbChannel(0.74f, pg, 0.55f), mixRgbChannel(0.86f, pb, 0.55f))
          accent = floatArrayOf(mixRgbChannel(0.45f, tr, 0.48f), mixRgbChannel(0.32f, tg, 0.48f), mixRgbChannel(0.92f, tb, 0.48f))
          wisp = floatArrayOf(mixRgbChannel(0.80f, pr, 0.25f), mixRgbChannel(0.92f, pg, 0.25f), mixRgbChannel(1.0f, pb, 0.25f))
        }
      }

      runtimeShader.setFloatUniform("u_time", smokePhase)
      runtimeShader.setFloatUniform("u_audio", smoothLevel)
      runtimeShader.setFloatUniform("u_saturation", currentSaturation)
      runtimeShader.setFloatUniform("u_resolution", r * 2f, r * 2f)
      runtimeShader.setFloatUniform("u_origin", cx - r, cy - r)
      runtimeShader.setFloatUniform("u_colDeep", deep[0], deep[1], deep[2])
      runtimeShader.setFloatUniform("u_colMid", mid[0], mid[1], mid[2])
      runtimeShader.setFloatUniform("u_colAccent", accent[0], accent[1], accent[2])
      runtimeShader.setFloatUniform("u_colWisp", wisp[0], wisp[1], wisp[2])

      paint.reset()
      paint.isAntiAlias = true
      paint.shader = runtimeShader
      canvas.drawCircle(cx, cy, r, paint)
    } else {
      // Fallback for Android < 13 (deep obsidian + smoky radial layers, zero white glass shine)
      paint.reset()
      paint.isAntiAlias = true
      paint.color = Color.rgb(8, 10, 23)
      canvas.drawCircle(cx, cy, r, paint)

      val radA = Math.toRadians((phase * currentSpeed * 1.5f).toDouble())
      val radB = Math.toRadians((-phase * currentSpeed * 1.1f + 120.0).toDouble())
      val orbitAmp = r * (0.28f + smoothLevel * 0.14f)

      val l1x = cx + cos(radA).toFloat() * orbitAmp
      val l1y = cy + sin(radA).toFloat() * orbitAmp
      paint.shader = RadialGradient(
        l1x, l1y, max(1f, r * (0.9f + smoothLevel * 0.4f)),
        intArrayOf(colorWithAlpha(if (isError) theme.error else theme.primary, 210), Color.TRANSPARENT),
        floatArrayOf(0f, 1f), Shader.TileMode.CLAMP
      )
      canvas.drawCircle(cx, cy, r, paint)

      val l2x = cx + cos(radB).toFloat() * orbitAmp
      val l2y = cy + sin(radB).toFloat() * orbitAmp
      paint.shader = RadialGradient(
        l2x, l2y, max(1f, r * (0.85f + smoothLevel * 0.35f)),
        intArrayOf(colorWithAlpha(if (isError) theme.errorContainer else theme.tertiary, 185), Color.TRANSPARENT),
        floatArrayOf(0f, 1f), Shader.TileMode.CLAMP
      )
      canvas.drawCircle(cx, cy, r, paint)
    }

    // Minimal center badge ONLY when Paused or Muted
    if (isPaused || isMuted) {
      val badgeR = 13f * density
      paint.reset()
      paint.isAntiAlias = true
      paint.color = if (isMuted) {
        colorWithAlpha(theme.errorContainer, 225)
      } else {
        colorWithAlpha(theme.surface, 210)
      }
      canvas.drawCircle(cx, cy, badgeR, paint)

      if (isPaused) {
        paint.color = theme.primary
        val tri = Path().apply {
          moveTo(cx - 3.5f * density, cy - 5.5f * density)
          lineTo(cx + 6f * density, cy)
          lineTo(cx - 3.5f * density, cy + 5.5f * density)
          close()
        }
        canvas.drawPath(tri, paint)
      } else {
        // Mic-off minimal glyph
        paint.color = theme.onErrorContainer
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 2f * density
        paint.strokeCap = Paint.Cap.ROUND
        canvas.drawRoundRect(
          RectF(cx - 3f * density, cy - 5.5f * density, cx + 3f * density, cy + 1.5f * density),
          3f * density,
          3f * density,
          paint
        )
        canvas.drawLine(cx - 5.5f * density, cy - 5.5f * density, cx + 5.5f * density, cy + 5.5f * density, paint)
      }
    }

    canvas.restore()

    // Crisp Material You circular rim stroke
    paint.reset()
    paint.isAntiAlias = true
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 1.25f * density
    paint.color = colorWithAlpha(theme.primary, if (isPaused) 65 else 130)
    canvas.drawCircle(cx, cy, r - 0.6f * density, paint)

    // Pending confirmation badge dot on top-right corner
    if (pendingCount > 0) {
      val dotCx = cx + r * 0.7f
      val dotCy = cy - r * 0.7f
      val dotR = 10f * density
      paint.reset()
      paint.isAntiAlias = true
      paint.color = theme.primary
      canvas.drawCircle(dotCx, dotCy, dotR, paint)

      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 2f * density
      paint.color = theme.background
      canvas.drawCircle(dotCx, dotCy, dotR, paint)

      badgeTextPaint.color = theme.onPrimary
      val textY = dotCy - (badgeTextPaint.descent() + badgeTextPaint.ascent()) / 2f
      canvas.drawText(pendingCount.toString(), dotCx, textY, badgeTextPaint)
    }
  }
}

/**
 * Bottom-center circular X target shown ONLY while dragging the orb (Video 2 interaction)
 */
private class DismissTargetView(context: Context) : View(context) {
  private val density = context.resources.displayMetrics.density
  private var theme = OverlayThemeColors()
  private var hovered = false
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

  init {
    setLayerType(LAYER_TYPE_SOFTWARE, null)
  }

  fun updateTheme(themeColors: OverlayThemeColors) {
    theme = themeColors
    postInvalidate()
  }

  fun setTargetHovered(isHovered: Boolean) {
    if (hovered != isHovered) {
      hovered = isHovered
      postInvalidate()
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val cx = width / 2f
    val cy = height / 2f
    val r = (if (hovered) 38f else 34f) * density

    val bgColor = if (hovered) theme.error else theme.primary
    val fgColor = if (hovered) theme.onError else theme.onPrimary

    paint.reset()
    paint.isAntiAlias = true
    paint.color = bgColor
    paint.setShadowLayer(10f * density, 0f, 3f * density, colorWithAlpha(bgColor, 130))
    canvas.drawCircle(cx, cy, r, paint)

    paint.clearShadowLayer()
    paint.color = fgColor
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 2.6f * density
    paint.strokeCap = Paint.Cap.ROUND
    val arm = 8.5f * density
    canvas.drawLine(cx - arm, cy - arm, cx + arm, cy + arm, paint)
    canvas.drawLine(cx + arm, cy - arm, cx - arm, cy + arm, paint)
  }
}

/**
 * Compact Material You Floating Bottom Dock opened on tapping the circular orb (Video 2 interaction)
 */
private class MaterialYouBottomDockView(
  context: Context,
  private val onExpand: () -> Unit,
  private val onCenterPillTap: () -> Unit,
  private val onMuteOrResumeTap: () -> Unit,
  private val onCollapseToOrb: () -> Unit
) : View(context) {

  private val density = context.resources.displayMetrics.density
  private var status = "listening"
  private var isMuted = false
  private var micLevel = 0f
  private var smoothLevel = 0f
  private var pendingCount = 0
  private var theme = OverlayThemeColors()
  private var phase = 0f

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    textSize = 11.5f * density
  }

  private val confirmChipRect = RectF()
  private val expandRect = RectF()
  private val centerPillRect = RectF()
  private val muteRect = RectF()
  private val collapseRect = RectF()
  private val clipPath = Path()

  private var animator: ValueAnimator? = null

  init {
    setLayerType(LAYER_TYPE_SOFTWARE, null)
    startAnimation()
  }

  fun updateState(
    status: String,
    muted: Boolean,
    level: Float,
    pending: Int,
    themeColors: OverlayThemeColors
  ) {
    this.status = status
    this.isMuted = muted
    this.micLevel = level.coerceIn(0f, 1f)
    this.pendingCount = pending
    this.theme = themeColors
    postInvalidate()
  }

  private fun startAnimation() {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(0f, 360f).apply {
      duration = 3200L
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener { anim ->
        phase = anim.animatedValue as Float
        val targetLevel = when {
          status == "paused" -> 0.04f
          status == "speaking" -> 0.54f + 0.36f * abs(sin(Math.toRadians(phase * 2.4).toFloat()))
          status == "thinking" -> 0.34f + 0.22f * abs(sin(Math.toRadians(phase * 1.4).toFloat()))
          isMuted -> 0.08f
          else -> max(0.18f, micLevel)
        }
        smoothLevel += (targetLevel - smoothLevel) * 0.22f
        invalidate()
      }
      start()
    }
  }

  fun stopAnimation() {
    animator?.cancel()
    animator = null
  }

  override fun onDetachedFromWindow() {
    stopAnimation()
    super.onDetachedFromWindow()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_OUTSIDE) {
      onCollapseToOrb()
      return true
    }
    if (event.actionMasked == MotionEvent.ACTION_UP) {
      val x = event.x
      val y = event.y
      when {
        pendingCount > 0 && confirmChipRect.contains(x, y) -> onExpand()
        expandRect.contains(x, y) -> onExpand()
        centerPillRect.contains(x, y) -> onCenterPillTap()
        muteRect.contains(x, y) -> onMuteOrResumeTap()
        collapseRect.contains(x, y) -> onCollapseToOrb()
      }
      return true
    }
    return event.actionMasked == MotionEvent.ACTION_DOWN
  }

  private fun drawCircleBtn(canvas: Canvas, rect: RectF, bg: Int, border: Int) {
    val cx = rect.centerX()
    val cy = rect.centerY()
    val r = rect.width() / 2f
    paint.reset()
    paint.isAntiAlias = true
    paint.color = bg
    paint.setShadowLayer(6f * density, 0f, 2f * density, Color.argb(65, 0, 0, 0))
    canvas.drawCircle(cx, cy, r, paint)

    paint.clearShadowLayer()
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 1f * density
    paint.color = border
    canvas.drawCircle(cx, cy, r - 0.5f * density, paint)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return

    val btnSize = 46f * density
    val pillW = 152f * density
    val pillH = 50f * density
    val gap = 10f * density
    val totalRowW = btnSize + gap + pillW + gap + btnSize + gap + btnSize
    val rowStartX = (w - totalRowW) / 2f
    val rowCenterY = h - 34f * density

    expandRect.set(rowStartX, rowCenterY - btnSize / 2f, rowStartX + btnSize, rowCenterY + btnSize / 2f)
    val pillLeft = expandRect.right + gap
    centerPillRect.set(pillLeft, rowCenterY - pillH / 2f, pillLeft + pillW, rowCenterY + pillH / 2f)
    val muteLeft = centerPillRect.right + gap
    muteRect.set(muteLeft, rowCenterY - btnSize / 2f, muteLeft + btnSize, rowCenterY + btnSize / 2f)
    val collapseLeft = muteRect.right + gap
    collapseRect.set(collapseLeft, rowCenterY - btnSize / 2f, collapseLeft + btnSize, rowCenterY + btnSize / 2f)

    // Optional confirm chip above dock when transactions await confirmation
    if (pendingCount > 0) {
      val chipW = 176f * density
      val chipH = 28f * density
      val chipLeft = (w - chipW) / 2f
      val chipTop = centerPillRect.top - chipH - 10f * density
      confirmChipRect.set(chipLeft, chipTop, chipLeft + chipW, chipTop + chipH)

      paint.reset()
      paint.isAntiAlias = true
      paint.color = theme.primaryContainer
      paint.setShadowLayer(6f * density, 0f, 2f * density, Color.argb(60, 0, 0, 0))
      canvas.drawRoundRect(confirmChipRect, chipH / 2f, chipH / 2f, paint)

      paint.clearShadowLayer()
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 1f * density
      paint.color = theme.outlineVariant
      canvas.drawRoundRect(confirmChipRect, chipH / 2f, chipH / 2f, paint)

      textPaint.color = theme.onSurface
      textPaint.textSize = 11f * density
      val label = "$pendingCount action${if (pendingCount > 1) "s" else ""} to confirm ›"
      val ty = confirmChipRect.centerY() - (textPaint.descent() + textPaint.ascent()) / 2f
      canvas.drawText(label, confirmChipRect.centerX(), ty, textPaint)
    } else {
      confirmChipRect.setEmpty()
    }

    // 1. Left circle button: Expand to full Financy Live screen
    drawCircleBtn(canvas, expandRect, theme.surface, theme.outlineVariant)
    paint.reset()
    paint.isAntiAlias = true
    paint.color = theme.onSurface
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 2f * density
    paint.strokeCap = Paint.Cap.ROUND
    val ecx = expandRect.centerX()
    val ecy = expandRect.centerY()
    val es = 6f * density
    // Two diagonal outward arrows (expand icon)
    canvas.drawLine(ecx - es, ecy + es, ecx + es, ecy - es, paint)
    canvas.drawLine(ecx + 1f * density, ecy - es, ecx + es, ecy - es, paint)
    canvas.drawLine(ecx + es, ecy - es, ecx + es, ecy - 1f * density, paint)
    canvas.drawLine(ecx - es, ecy + 1f * density, ecx - es, ecy + es, paint)
    canvas.drawLine(ecx - es, ecy + es, ecx - 1f * density, ecy + es, paint)

    // 2. Center Wide Glowing Material You Voice Pill (Video 2 centerpiece!)
    val pillR = pillH / 2f
    paint.reset()
    paint.isAntiAlias = true
    paint.color = Color.TRANSPARENT
    paint.setShadowLayer(
      10f * density,
      0f,
      3f * density,
      colorWithAlpha(theme.primary, if (status == "paused") 35 else 110)
    )
    canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)

    canvas.save()
    clipPath.reset()
    clipPath.addRoundRect(centerPillRect, pillR, pillR, Path.Direction.CW)
    canvas.clipPath(clipPath)

    // Pill base gradient
    paint.reset()
    paint.isAntiAlias = true
    val topBase = if (theme.isDark) theme.surface else theme.surfaceVariant
    val bottomBase = if (theme.isDark) theme.background else theme.primaryContainer
    paint.shader = LinearGradient(
      centerPillRect.centerX(),
      centerPillRect.top,
      centerPillRect.centerX(),
      centerPillRect.bottom,
      intArrayOf(topBase, bottomBase),
      floatArrayOf(0f, 1f),
      Shader.TileMode.CLAMP
    )
    canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)

    // Multi-lobe counter-orbiting iridescent fluid glow inside the bottom dock pill
    val isPaused = status == "paused"
    val pSpeed = when {
      isPaused -> 0.35f
      status == "thinking" -> 2.4f
      status == "speaking" -> 1.8f
      else -> 1.0f
    }
    val pRadA = Math.toRadians((phase * pSpeed).toDouble())
    val pRadB = Math.toRadians((-phase * pSpeed * 0.78 + 140.0).toDouble())

    if (isPaused) {
      paint.reset()
      paint.isAntiAlias = true
      paint.shader = RadialGradient(
        centerPillRect.centerX(),
        centerPillRect.bottom + pillH * 0.25f,
        max(1f, pillW * 0.55f),
        intArrayOf(
          colorWithAlpha(theme.onSurfaceVariant, 95),
          colorWithAlpha(theme.onSurfaceVariant, 28),
          Color.TRANSPARENT
        ),
        floatArrayOf(0f, 0.55f, 1f),
        Shader.TileMode.CLAMP
      )
      canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)
    } else {
      // Plasma Lobe 1 (Primary)
      paint.reset()
      paint.isAntiAlias = true
      paint.shader = RadialGradient(
        centerPillRect.centerX() + cos(pRadA).toFloat() * pillW * 0.26f,
        centerPillRect.bottom + pillH * (0.18f - smoothLevel * 0.38f),
        max(1f, pillW * (0.44f + smoothLevel * 0.26f)),
        intArrayOf(
          colorWithAlpha(theme.primary, 235),
          colorWithAlpha(theme.tertiary, 130),
          Color.TRANSPARENT
        ),
        floatArrayOf(0f, 0.55f, 1f),
        Shader.TileMode.CLAMP
      )
      canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)

      // Plasma Lobe 2 (Counter-orbiting Tertiary)
      paint.reset()
      paint.isAntiAlias = true
      paint.shader = RadialGradient(
        centerPillRect.centerX() + cos(pRadB).toFloat() * pillW * 0.28f,
        centerPillRect.centerY() + sin(pRadB).toFloat() * pillH * 0.24f,
        max(1f, pillW * (0.38f + smoothLevel * 0.22f)),
        intArrayOf(
          colorWithAlpha(theme.tertiary, 200),
          colorWithAlpha(theme.primaryContainer, 110),
          Color.TRANSPARENT
        ),
        floatArrayOf(0f, 0.58f, 1f),
        Shader.TileMode.CLAMP
      )
      canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)

      // Luminous Core Highlight
      paint.reset()
      paint.isAntiAlias = true
      paint.shader = RadialGradient(
        centerPillRect.centerX() + sin(pRadA).toFloat() * pillW * 0.16f,
        centerPillRect.bottom + pillH * (0.12f - smoothLevel * 0.32f),
        max(1f, pillW * (0.28f + smoothLevel * 0.2f)),
        intArrayOf(
          colorWithAlpha(if (theme.isDark) theme.onPrimary else theme.surface, 200),
          colorWithAlpha(theme.primary, 155),
          Color.TRANSPARENT
        ),
        floatArrayOf(0f, 0.45f, 1f),
        Shader.TileMode.CLAMP
      )
      canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)
    }

    // Subtle hint text inside pill ONLY when Paused / Muted / Connecting / Thinking
    val hint = when {
      isPaused -> "Paused • Tap"
      isMuted -> "Muted"
      status == "connecting" -> "Connecting..."
      status == "thinking" -> "Checking..."
      else -> null
    }
    if (hint != null) {
      textPaint.color = theme.onSurface
      textPaint.textSize = 11.5f * density
      val ty = centerPillRect.centerY() - (textPaint.descent() + textPaint.ascent()) / 2f
      canvas.drawText(hint, centerPillRect.centerX(), ty, textPaint)
    }

    canvas.restore()

    // Crisp Material You pill rim
    paint.reset()
    paint.isAntiAlias = true
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 1.2f * density
    paint.color = colorWithAlpha(theme.primary, if (isPaused) 65 else 130)
    canvas.drawRoundRect(centerPillRect, pillR, pillR, paint)

    // 3. Right Button 1: Mute / Unmute (or Resume when paused)
    val muteBg = when {
      isPaused -> theme.primary
      isMuted -> theme.errorContainer
      else -> theme.surface
    }
    val muteFg = when {
      isPaused -> theme.onPrimary
      isMuted -> theme.onErrorContainer
      else -> theme.onSurface
    }
    drawCircleBtn(canvas, muteRect, muteBg, theme.outlineVariant)

    val mcx = muteRect.centerX()
    val mcy = muteRect.centerY()
    paint.reset()
    paint.isAntiAlias = true
    paint.color = muteFg
    if (isPaused) {
      val tri = Path().apply {
        moveTo(mcx - 3.5f * density, mcy - 6f * density)
        lineTo(mcx + 6.5f * density, mcy)
        lineTo(mcx - 3.5f * density, mcy + 6f * density)
        close()
      }
      canvas.drawPath(tri, paint)
    } else {
      paint.style = Paint.Style.STROKE
      paint.strokeWidth = 2f * density
      paint.strokeCap = Paint.Cap.ROUND
      canvas.drawRoundRect(
        RectF(mcx - 3.2f * density, mcy - 6.5f * density, mcx + 3.2f * density, mcy + 1f * density),
        3.2f * density,
        3.2f * density,
        paint
      )
      canvas.drawArc(
        RectF(mcx - 6.5f * density, mcy - 4f * density, mcx + 6.5f * density, mcy + 5.5f * density),
        10f,
        160f,
        false,
        paint
      )
      canvas.drawLine(mcx, mcy + 5.5f * density, mcx, mcy + 8.5f * density, paint)
      if (isMuted) {
        canvas.drawLine(mcx - 7f * density, mcy - 7f * density, mcx + 7f * density, mcy + 7f * density, paint)
      }
    }

    // 4. Right Button 2: Collapse back to floating circular orb (chevron-down)
    drawCircleBtn(canvas, collapseRect, theme.surfaceVariant, theme.outlineVariant)
    paint.reset()
    paint.isAntiAlias = true
    paint.color = theme.onSurfaceVariant
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 2.2f * density
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    val ccx = collapseRect.centerX()
    val ccy = collapseRect.centerY()
    val chevron = Path().apply {
      moveTo(ccx - 6f * density, ccy - 2.5f * density)
      lineTo(ccx, ccy + 3.5f * density)
      lineTo(ccx + 6f * density, ccy - 2.5f * density)
    }
    canvas.drawPath(chevron, paint)
  }
}
