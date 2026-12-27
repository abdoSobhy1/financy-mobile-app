package com.sobhy.financy

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.os.Build
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewParent
import com.example.liquidglass.GlassMaterial
import com.example.liquidglass.LiquidGlassView
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.uimanager.annotations.ReactProp

/**
 * Non-intercepting LiquidGlassView host for React Native.
 * Acts as a pure visual optical lens backdrop layer so React Native Pressables,
 * ScrollViews, and GestureHandlers keep full native touch control.
 */
class FinancyLiquidGlassHostView(context: Context) : LiquidGlassView(context) {

  var backdropNativeId: String? = null
    set(value) {
      if (field != value) {
        field = value
        resolveBackdropSource()
      }
    }

  var backdropViewTag: Int = -1
    set(value) {
      if (field != value) {
        field = value
        resolveBackdropSource()
      }
    }

  private val retryAttachRunnable = Runnable { resolveBackdropSource() }

  init {
    isClickable = false
    isFocusable = false
    enablePressEffect = false
    enableShadow = false
    useShaderPipeline = true
    adaptiveLensScale = true
    useHardwareBlurWhenPossible = true
    enableOptimizedCapture = true
    highQualityBlur = false
    globalDownsampleFactor = 0.35f
    downsampleScale = 5
    dispersionDownsample = 0.25f
    material = GlassMaterial.CLEAR
    refractionFalloff = 1.75f
    dispersionStrength = 0.08f
    blurAmount = 0.11f
    saturation = 136f
    enableSensorHighlight = false
    enableAdaptiveTint = false
  }

  override fun onInterceptTouchEvent(ev: MotionEvent?): Boolean = false

  override fun onTouchEvent(event: MotionEvent): Boolean = false

  override fun draw(canvas: Canvas) {
    try {
      super.draw(canvas)
    } catch (_: IllegalStateException) {
      // Guard against nested RenderNode.beginRecording() from third-party blur targets
    }
  }

  override fun onDraw(canvas: Canvas) {
    try {
      super.onDraw(canvas)
    } catch (_: IllegalStateException) {
      // Guard against nested RenderNode.beginRecording() from third-party blur targets
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    resolveBackdropSource()
    // Re-resolve one frame later in case Fabric mounted the backdrop sibling right after us
    post(retryAttachRunnable)
    postDelayed(retryAttachRunnable, 80L)
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(retryAttachRunnable)
    backdropSource = null
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w > 0 && h > 0 && backdropSource == null) {
      resolveBackdropSource()
    }
  }

  private fun isUnsafeBackdrop(candidate: View): Boolean {
    if (candidate === this) return true
    // NEVER allow an ancestor of `this` as backdropSource — guarantees an acyclic RenderNode DAG
    // and eliminates libhwui RenderNode::prepareTreeImpl infinite recursion crashes!
    var p: ViewParent? = parent
    while (p != null) {
      if (p === candidate) return true
      p = p.parent
    }
    val name = candidate.javaClass.name
    if (name.contains("blurview", ignoreCase = true) || name.contains("BlurTarget", ignoreCase = true)) {
      return true
    }
    return false
  }

  internal fun resolveBackdropSource() {
    if (!isAttachedToWindow) return

    // 1. Explicit React node tag (sibling screen container passed from TabBar / AiChat composer)
    if (backdropViewTag > 0) {
      val themedCtx = context as? ThemedReactContext
      if (themedCtx != null) {
        try {
          val uiManager = UIManagerHelper.getUIManager(themedCtx, backdropViewTag)
          val target = uiManager?.resolveView(backdropViewTag)
          if (target != null && !isUnsafeBackdrop(target)) {
            backdropSource = target
            invalidate()
            return
          }
        } catch (_: Throwable) {
          // Fall through to nativeID resolution
        }
      }
    }

    // 2. Nearest non-ancestor sibling matching backdropNativeId (e.g. "financy_screen_backdrop")
    val targetId = backdropNativeId
    if (!targetId.isNullOrEmpty()) {
      val found = findNearestSiblingByNativeId(targetId)
      if (found != null && !isUnsafeBackdrop(found)) {
        backdropSource = found
        invalidate()
        return
      }
    }
  }

  private fun findNearestSiblingByNativeId(targetId: String): View? {
    val tagKey = com.facebook.react.R.id.view_tag_native_id
    var current: View? = parent as? View
    while (current != null) {
      if (current is ViewGroup) {
        for (i in 0 until current.childCount) {
          val child = current.getChildAt(i)
          if (!isUnsafeBackdrop(child) && targetId == child.getTag(tagKey)) {
            return child
          }
        }
      }
      current = current.parent as? View
    }
    return null
  }
}

class FinancyLiquidGlassViewManager : SimpleViewManager<FinancyLiquidGlassHostView>() {

  override fun getName(): String = "FinancyLiquidGlassView"

  override fun createViewInstance(reactContext: ThemedReactContext): FinancyLiquidGlassHostView {
    return FinancyLiquidGlassHostView(reactContext)
  }

  private fun dpToPx(view: View, dp: Float): Float {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      dp,
      view.resources.displayMetrics
    )
  }

  @ReactProp(name = "cornerRadius", defaultFloat = 20f)
  fun setCornerRadius(view: FinancyLiquidGlassHostView, dp: Float) {
    view.cornerRadius = if (dp >= 500f) 9999f else dpToPx(view, dp.coerceAtLeast(0f))
  }

  @ReactProp(name = "bevelWidth", defaultFloat = 20f)
  fun setBevelWidth(view: FinancyLiquidGlassHostView, dp: Float) {
    view.bevelWidth = dpToPx(view, dp.coerceIn(2f, 64f))
  }

  @ReactProp(name = "refractionHeight", defaultFloat = 12f)
  fun setRefractionHeight(view: FinancyLiquidGlassHostView, dp: Float) {
    view.refractionHeight = dpToPx(view, dp.coerceIn(0f, 80f))
  }

  @ReactProp(name = "dispersionStrength", defaultFloat = 0.12f)
  fun setDispersionStrength(view: FinancyLiquidGlassHostView, strength: Float) {
    view.dispersionStrength = strength.coerceIn(0f, 1f)
  }

  @ReactProp(name = "blurAmount", defaultFloat = 0.065f)
  fun setBlurAmount(view: FinancyLiquidGlassHostView, amount: Float) {
    view.blurAmount = amount.coerceIn(0f, 1f)
  }

  @ReactProp(name = "saturation", defaultFloat = 135f)
  fun setSaturation(view: FinancyLiquidGlassHostView, saturation: Float) {
    view.saturation = saturation.coerceIn(50f, 220f)
  }

  @ReactProp(name = "glassTint")
  fun setGlassTint(view: FinancyLiquidGlassHostView, colorHex: String?) {
    if (colorHex.isNullOrBlank()) {
      view.glassTint = Color.TRANSPARENT
      return
    }
    try {
      view.glassTint = Color.parseColor(colorHex)
    } catch (_: Throwable) {
      view.glassTint = Color.TRANSPARENT
    }
  }

  @ReactProp(name = "sensorHighlight", defaultBoolean = true)
  fun setSensorHighlight(view: FinancyLiquidGlassHostView, enabled: Boolean) {
    view.enableSensorHighlight = enabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
  }

  @ReactProp(name = "adaptiveTint", defaultBoolean = false)
  fun setAdaptiveTint(view: FinancyLiquidGlassHostView, enabled: Boolean) {
    view.enableAdaptiveTint = enabled
  }

  @ReactProp(name = "dynamicBackground", defaultBoolean = false)
  fun setDynamicBackground(view: FinancyLiquidGlassHostView, enabled: Boolean) {
    view.enableDynamicBackground = enabled
    // Lighter capture resolution on live-scrolling chrome (~4x fewer shaded pixels per frame)
    view.globalDownsampleFactor = if (enabled) 0.28f else 0.38f
    view.downsampleScale = if (enabled) 6 else 5
  }

  @ReactProp(name = "overLight", defaultBoolean = false)
  fun setOverLight(view: FinancyLiquidGlassHostView, overLight: Boolean) {
    view.overLight = overLight
  }

  @ReactProp(name = "material")
  fun setMaterial(view: FinancyLiquidGlassHostView, material: String?) {
    view.material = if (material == "clear") GlassMaterial.CLEAR else GlassMaterial.REGULAR
  }

  @ReactProp(name = "backdropNativeId")
  fun setBackdropNativeId(view: FinancyLiquidGlassHostView, nativeId: String?) {
    view.backdropNativeId = nativeId
  }

  @ReactProp(name = "backdropViewTag", defaultInt = -1)
  fun setBackdropViewTag(view: FinancyLiquidGlassHostView, tag: Int) {
    view.backdropViewTag = tag
  }
}

class LiquidGlassPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    emptyList()

  override fun createViewManagers(
    reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> = listOf(FinancyLiquidGlassViewManager())
}
