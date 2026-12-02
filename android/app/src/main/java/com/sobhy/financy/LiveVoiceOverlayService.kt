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
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import android.graphics.Typeface
import android.os.Build
import android.os.IBinder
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
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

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
  }

  private var windowManager: WindowManager? = null
  private var bubbleView: GeminiOverlayBubbleView? = null
  private var layoutParams: WindowManager.LayoutParams? = null

  private var currentStatus = "listening"
  private var currentMuted = false
  private var currentLevel = 0f
  private var currentPendingCount = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    windowManager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    ensureNotificationChannel()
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
          description = "Keeps Gemini Live voice active while you switch apps"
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
      currentPendingCount > 0 -> "$currentPendingCount transaction(s) waiting to confirm"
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

  private fun startInForeground() {
    val notification = buildForegroundNotification()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIF_ID, notification)
      }
    } catch (_: Exception) {
      try {
        startForeground(NOTIF_ID, notification)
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
    }

    when (action) {
      ACTION_START_FOREGROUND -> {
        startInForeground()
      }
      ACTION_SHOW_OVERLAY -> {
        startInForeground()
        showBubbleOverlay()
        bubbleView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount)
      }
      ACTION_UPDATE -> {
        bubbleView?.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount)
        updateNotification()
      }
      ACTION_HIDE_OVERLAY -> {
        removeBubbleOverlay()
      }
      ACTION_STOP_ALL -> {
        removeBubbleOverlay()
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

  private fun emitJsAction(actionName: String) {
    try {
      val app = applicationContext as? ReactApplication
      val reactContext = app?.reactHost?.currentReactContext
      if (reactContext != null && reactContext.hasActiveReactInstance()) {
        val map = Arguments.createMap()
        map.putString("action", actionName)
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("onLiveOverlayAction", map)
      }
    } catch (_: Exception) {
    }
  }

  private fun bringAppToFront() {
    try {
      val intent = Intent(this, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
      }
      startActivity(intent)
    } catch (_: Exception) {
    }
  }

  private fun showBubbleOverlay() {
    if (bubbleView != null) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
      return
    }
    val wm = windowManager ?: return
    val dm = resources.displayMetrics
    val density = dm.density
    val viewWidth = (196f * density).toInt()
    val viewHeight = (68f * density).toInt()

    val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }

    val params = WindowManager.LayoutParams(
      viewWidth,
      viewHeight,
      overlayType,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = dm.widthPixels - viewWidth - (8f * density).toInt()
      y = (dm.heightPixels * 0.62f).toInt()
    }

    val view = GeminiOverlayBubbleView(
      context = this,
      onExpand = {
        bringAppToFront()
        emitJsAction("expand")
      },
      onPrimaryAction = {
        if (currentStatus == "paused") {
          emitJsAction("resume")
        } else {
          emitJsAction("toggleMute")
        }
      },
      onEndCall = {
        emitJsAction("end")
      },
      onDragMove = { dx, dy ->
        val lp = layoutParams ?: return@GeminiOverlayBubbleView
        val screenW = resources.displayMetrics.widthPixels
        val screenH = resources.displayMetrics.heightPixels
        val margin = (4f * density).toInt()
        lp.x = max(margin, min(screenW - viewWidth - margin, dx))
        lp.y = max((36f * density).toInt(), min(screenH - viewHeight - (48f * density).toInt(), dy))
        try {
          wm.updateViewLayout(bubbleView, lp)
        } catch (_: Exception) {
        }
      },
      onDragEnd = { currentX, currentY ->
        val lp = layoutParams ?: return@GeminiOverlayBubbleView
        val screenW = resources.displayMetrics.widthPixels
        val margin = (6f * density).toInt()
        val snapX = if (currentX + viewWidth / 2 < screenW / 2) margin else screenW - viewWidth - margin
        val animator = ValueAnimator.ofInt(currentX, snapX).apply {
          duration = 200L
          addUpdateListener { anim ->
            lp.x = anim.animatedValue as Int
            lp.y = currentY
            try {
              wm.updateViewLayout(bubbleView, lp)
            } catch (_: Exception) {
            }
          }
        }
        animator.start()
      },
      getCurrentPos = {
        val lp = layoutParams
        Pair(lp?.x ?: 0, lp?.y ?: 0)
      }
    )

    view.updateState(currentStatus, currentMuted, currentLevel, currentPendingCount)
    try {
      wm.addView(view, params)
      bubbleView = view
      layoutParams = params
    } catch (_: Exception) {
    }
  }

  private fun removeBubbleOverlay() {
    val view = bubbleView ?: return
    bubbleView = null
    layoutParams = null
    view.stopAnimation()
    try {
      windowManager?.removeView(view)
    } catch (_: Exception) {
    }
  }

  override fun onDestroy() {
    removeBubbleOverlay()
    super.onDestroy()
  }
}

/**
 * Custom Canvas Gemini-Live floating pill with rotating multi-color SweepGradient aura,
 * audio-reactive equalizer waveform, drag-to-snap, and direct Mute/Resume/End controls.
 */
private class GeminiOverlayBubbleView(
  context: Context,
  private val onExpand: () -> Unit,
  private val onPrimaryAction: () -> Unit,
  private val onEndCall: () -> Unit,
  private val onDragMove: (Int, Int) -> Unit,
  private val onDragEnd: (Int, Int) -> Unit,
  private val getCurrentPos: () -> Pair<Int, Int>,
) : View(context) {

  private val density = context.resources.displayMetrics.density
  private val pad = 7f * density

  private var status = "listening"
  private var isMuted = false
  private var targetLevel = 0f
  private var smoothLevel = 0f
  private var pendingCount = 0
  private var angleDeg = 0f
  private var wavePhase = 0f

  private val pillRect = RectF()
  private val borderMatrix = Matrix()
  private val orbMatrix = Matrix()

  private val geminiColors = intArrayOf(
    Color.parseColor("#4285F4"), // Gemini Blue
    Color.parseColor("#22D3EE"), // Cyan
    Color.parseColor("#9B72CB"), // Violet
    Color.parseColor("#EC4899"), // Magenta Pink
    Color.parseColor("#4285F4"),
  )

  private val pausedColors = intArrayOf(
    Color.parseColor("#64748B"),
    Color.parseColor("#94A3B8"),
    Color.parseColor("#475569"),
    Color.parseColor("#64748B"),
  )

  private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.parseColor("#F00C111E")
    style = Paint.Style.FILL
  }
  private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 2.4f * density
  }
  private val orbBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.FILL
  }
  private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.FILL
  }
  private val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 11.5f * density
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  }
  private val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.parseColor("#7DD3FC")
    textSize = 10f * density
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  }
  private val btnBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.FILL
  }
  private val iconStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.STROKE
    strokeWidth = 1.8f * density
    strokeCap = Paint.Cap.ROUND
  }
  private val iconFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    style = Paint.Style.FILL
  }

  private var borderShader: SweepGradient? = null
  private var orbShader: SweepGradient? = null
  private var lastShaderPaused = false

  private var btn1CenterX = 0f
  private var btn2CenterX = 0f
  private var btnCenterY = 0f
  private var btnRadius = 15f * density

  private var touchStartRawX = 0f
  private var touchStartRawY = 0f
  private var startWinX = 0
  private var startWinY = 0
  private var isDragging = false

  private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
    duration = 1000L
    repeatCount = ValueAnimator.INFINITE
    interpolator = LinearInterpolator()
    addUpdateListener {
      val speed = when {
        status == "paused" -> 0.6f
        status == "speaking" -> 5.2f
        status == "thinking" -> 3.8f
        else -> 1.8f + smoothLevel * 4.5f
      }
      angleDeg = (angleDeg + speed) % 360f
      wavePhase = (wavePhase + (if (status == "speaking") 0.24f else 0.14f)) % 62.83f
      val desired = when {
        status == "paused" || isMuted -> 0.05f
        status == "speaking" -> 0.55f + 0.35f * abs(sin(wavePhase.toDouble())).toFloat()
        status == "thinking" -> 0.35f
        else -> targetLevel
      }
      smoothLevel += (desired - smoothLevel) * 0.26f
      invalidate()
    }
  }

  init {
    setLayerType(LAYER_TYPE_HARDWARE, null)
    animator.start()
  }

  fun updateState(nextStatus: String, muted: Boolean, level: Float, pending: Int) {
    status = nextStatus
    isMuted = muted
    targetLevel = level.coerceIn(0f, 1f)
    pendingCount = pending
  }

  fun stopAnimation() {
    animator.cancel()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    rebuildShaders(w.toFloat(), h.toFloat(), status == "paused")
  }

  private fun rebuildShaders(w: Float, h: Float, isPausedState: Boolean) {
    val colors = if (isPausedState) pausedColors else geminiColors
    borderShader = SweepGradient(w / 2f, h / 2f, colors, null)
    val orbCx = pad + 21f * density
    val orbCy = h / 2f
    orbShader = SweepGradient(orbCx, orbCy, colors, null)
    lastShaderPaused = isPausedState
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return

    val isPaused = status == "paused"
    if (borderShader == null || lastShaderPaused != isPaused) {
      rebuildShaders(w, h, isPaused)
    }

    pillRect.set(pad, pad, w - pad, h - pad)
    val pillRadius = pillRect.height() / 2f

    // 1. Soft reactive Gemini outer glow halo
    val glowAlpha = if (isPaused) 28 else (48 + (smoothLevel * 95f).toInt()).coerceIn(48, 150)
    glowPaint.shader = RadialGradient(
      pillRect.left + 28f * density,
      h / 2f,
      (34f + smoothLevel * 14f) * density,
      Color.argb(glowAlpha, 66, 133, 244),
      Color.TRANSPARENT,
      Shader.TileMode.CLAMP
    )
    canvas.drawRoundRect(
      pad - 4f * density,
      pad - 4f * density,
      w - pad + 4f * density,
      h - pad + 4f * density,
      pillRadius + 4f * density,
      pillRadius + 4f * density,
      glowPaint
    )

    // 2. Dark glassmorphic pill background
    canvas.drawRoundRect(pillRect, pillRadius, pillRadius, fillPaint)

    // 3. Rotating Gemini SweepGradient pill border
    borderMatrix.setRotate(angleDeg, w / 2f, h / 2f)
    borderShader?.setLocalMatrix(borderMatrix)
    borderPaint.shader = borderShader
    borderPaint.strokeWidth = (2.1f + smoothLevel * 1.4f) * density
    canvas.drawRoundRect(pillRect, pillRadius, pillRadius, borderPaint)

    // 4. Glowing circular Gemini Orb on the left
    val orbRadius = (18f + smoothLevel * 2.2f) * density
    val orbCx = pillRect.left + 23f * density
    val orbCy = h / 2f
    orbMatrix.setRotate(-angleDeg * 1.3f, orbCx, orbCy)
    orbShader?.setLocalMatrix(orbMatrix)
    orbBgPaint.shader = orbShader
    canvas.drawCircle(orbCx, orbCy, orbRadius, orbBgPaint)

    // Inner dark glass core inside orb for crisp Gemini ring contrast
    val innerCorePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(170, 10, 15, 28)
      style = Paint.Style.FILL
    }
    canvas.drawCircle(orbCx, orbCy, orbRadius - 2.6f * density, innerCorePaint)

    // Draw orb glyph: Play icon when paused, animated 4-bar waveform when active
    if (isPaused) {
      val path = Path().apply {
        moveTo(orbCx - 4f * density, orbCy - 6f * density)
        lineTo(orbCx + 6.5f * density, orbCy)
        lineTo(orbCx - 4f * density, orbCy + 6f * density)
        close()
      }
      canvas.drawPath(path, iconFillPaint)
    } else {
      val barW = 2.4f * density
      val barGap = 4.6f * density
      val baseX = orbCx - 1.5f * barGap
      for (i in 0..3) {
        val phaseOffset = i * 0.9f
        val wave = abs(sin((wavePhase + phaseOffset).toDouble())).toFloat()
        val factor = if (isMuted) 0.15f else (0.28f + smoothLevel * 0.72f * (0.45f + 0.55f * wave))
        val barH = (4f + factor * 14f) * density
        val left = baseX + i * barGap - barW / 2f
        canvas.drawRoundRect(
          left,
          orbCy - barH / 2f,
          left + barW,
          orbCy + barH / 2f,
          barW / 2f,
          barW / 2f,
          barPaint
        )
      }
    }

    // 5. Status text in center
    val textX = orbCx + 22f * density
    val statusLabel = when {
      pendingCount > 0 -> "$pendingCount confirm"
      isPaused -> "Paused"
      status == "speaking" -> "Speaking"
      status == "thinking" -> "Checking"
      isMuted -> "Muted"
      else -> "Listening"
    }
    subPaint.color = when {
      pendingCount > 0 -> Color.parseColor("#FBBF24")
      isPaused -> Color.parseColor("#94A3B8")
      status == "speaking" -> Color.parseColor("#38BDF8")
      isMuted -> Color.parseColor("#F87171")
      else -> Color.parseColor("#4ADE80")
    }
    canvas.drawText("AI Live", textX, orbCy - 2.5f * density, titlePaint)
    canvas.drawText(statusLabel, textX, orbCy + 10.5f * density, subPaint)

    // 6. Right circular mini-buttons: [Mute or Play] & [End X]
    btnCenterY = orbCy
    btnRadius = 14.5f * density
    btn2CenterX = pillRect.right - 20f * density
    btn1CenterX = btn2CenterX - 33f * density

    // Button 1: Play (green) if paused, else Mute toggle
    btnBgPaint.color = when {
      isPaused -> Color.parseColor("#16A34A")
      isMuted -> Color.parseColor("#7F1D1D")
      else -> Color.parseColor("#1E293B")
    }
    canvas.drawCircle(btn1CenterX, btnCenterY, btnRadius, btnBgPaint)

    if (isPaused) {
      val playPath = Path().apply {
        moveTo(btn1CenterX - 3.2f * density, btnCenterY - 4.8f * density)
        lineTo(btn1CenterX + 5.2f * density, btnCenterY)
        lineTo(btn1CenterX - 3.2f * density, btnCenterY + 4.8f * density)
        close()
      }
      canvas.drawPath(playPath, iconFillPaint)
    } else {
      // Minimal mic glyph
      val micW = 3.2f * density
      val micH = 5.5f * density
      canvas.drawRoundRect(
        btn1CenterX - micW,
        btnCenterY - micH - 1f * density,
        btn1CenterX + micW,
        btnCenterY + 1.5f * density,
        micW,
        micW,
        iconStrokePaint
      )
      canvas.drawLine(
        btn1CenterX,
        btnCenterY + 3.5f * density,
        btn1CenterX,
        btnCenterY + 6.5f * density,
        iconStrokePaint
      )
      if (isMuted) {
        canvas.drawLine(
          btn1CenterX - 6f * density,
          btnCenterY - 6f * density,
          btn1CenterX + 6f * density,
          btnCenterY + 6f * density,
          iconStrokePaint
        )
      }
    }

    // Button 2: Red End Call X
    btnBgPaint.color = Color.parseColor("#DC2626")
    canvas.drawCircle(btn2CenterX, btnCenterY, btnRadius, btnBgPaint)
    val xOff = 4.6f * density
    canvas.drawLine(
      btn2CenterX - xOff,
      btnCenterY - xOff,
      btn2CenterX + xOff,
      btnCenterY + xOff,
      iconStrokePaint
    )
    canvas.drawLine(
      btn2CenterX + xOff,
      btnCenterY - xOff,
      btn2CenterX - xOff,
      btnCenterY + xOff,
      iconStrokePaint
    )
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        touchStartRawX = event.rawX
        touchStartRawY = event.rawY
        val pos = getCurrentPos()
        startWinX = pos.first
        startWinY = pos.second
        isDragging = false
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = (event.rawX - touchStartRawX).toInt()
        val dy = (event.rawY - touchStartRawY).toInt()
        if (!isDragging && hypot(dx.toDouble(), dy.toDouble()) > 8.0 * density) {
          isDragging = true
        }
        if (isDragging) {
          onDragMove(startWinX + dx, startWinY + dy)
        }
        return true
      }
      MotionEvent.ACTION_UP -> {
        if (isDragging) {
          val pos = getCurrentPos()
          onDragEnd(pos.first, pos.second)
        } else {
          val x = event.x
          val y = event.y
          val hitR = btnRadius + 5f * density
          when {
            hypot((x - btn2CenterX).toDouble(), (y - btnCenterY).toDouble()) <= hitR -> onEndCall()
            hypot((x - btn1CenterX).toDouble(), (y - btnCenterY).toDouble()) <= hitR -> onPrimaryAction()
            else -> onExpand()
          }
        }
        isDragging = false
        return true
      }
      MotionEvent.ACTION_CANCEL -> {
        isDragging = false
        return true
      }
    }
    return super.onTouchEvent(event)
  }
}
