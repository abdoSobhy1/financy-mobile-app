import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, type TextInput } from "react-native";
import {
  addMoney,
  arabicToWesternDigits,
  formatMoneyInput,
  normalizeMoney,
  subtractMoney,
  triggerHaptic,
} from "../../../shared/utils";

export interface AmountSelection {
  start: number;
  end: number;
}

const MATH_OPERATORS = ["+", "-", "*", "/"];

function clampSelection(sel: AmountSelection, len: number): AmountSelection {
  const start = Math.max(0, Math.min(sel.start, len));
  const end = Math.max(start, Math.min(sel.end, len));
  return { start, end };
}

/**
 * Pure cursor-aware insert helper for CustomKeypad.
 * Inserts digits/decimal/operators at the exact cursor position (or replaces
 * the selected range) instead of always appending at the end.
 */
export function applyKeypadInsert(
  prev: string,
  selection: AmountSelection,
  key: string,
): { value: string; cursor: number } {
  const { start, end } = clampSelection(selection, prev.length);
  const before = prev.slice(0, start);
  const after = prev.slice(end);
  const isOp = MATH_OPERATORS.includes(key);

  if (isOp) {
    if (!before) {
      return { value: prev, cursor: start };
    }
    const lastBefore = before.slice(-1);
    if (MATH_OPERATORS.includes(lastBefore) || lastBefore === ".") {
      const next = before.slice(0, -1) + key + after;
      return { value: next, cursor: before.length };
    }
    const firstAfter = after.slice(0, 1);
    if (MATH_OPERATORS.includes(firstAfter)) {
      const next = before + key + after.slice(1);
      return { value: next, cursor: before.length + 1 };
    }
    return { value: before + key + after, cursor: before.length + 1 };
  }

  if (key === ".") {
    const leftMatch = before.match(/[^+\-*/]*$/);
    const rightMatch = after.match(/^[^+\-*/]*/);
    const leftPart = leftMatch ? leftMatch[0] : "";
    const rightPart = rightMatch ? rightMatch[0] : "";
    if ((leftPart + rightPart).includes(".")) {
      return { value: prev, cursor: start };
    }
    if (!leftPart) {
      return { value: before + "0." + after, cursor: before.length + 2 };
    }
    return { value: before + "." + after, cursor: before.length + 1 };
  }

  return { value: before + key + after, cursor: before.length + key.length };
}

/**
 * Pure cursor-aware backspace helper for CustomKeypad.
 * Deletes the selected range if non-empty, or the single character immediately
 * before the cursor without touching digits after the cursor.
 */
export function applyKeypadBackspace(
  prev: string,
  selection: AmountSelection,
): { value: string; cursor: number } {
  const { start, end } = clampSelection(selection, prev.length);
  if (end > start) {
    return { value: prev.slice(0, start) + prev.slice(end), cursor: start };
  }
  if (start === 0) {
    return { value: prev, cursor: 0 };
  }
  return {
    value: prev.slice(0, start - 1) + prev.slice(start),
    cursor: start - 1,
  };
}

export const KEYPAD_HEIGHT = 350;

export const arabicToWestern = (str: string): string => arabicToWesternDigits(str);

export const evaluateMath = (expr: string): number => {
  const normalized = arabicToWestern(expr);
  const sanitized = normalized
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/[^-()\d/*+.]/g, "");
  if (!sanitized) return 0;

  let index = 0;

  const parseExpression = (): number => {
    let value = parseTerm();
    while (index < sanitized.length) {
      const op = sanitized[index];
      if (op !== "+" && op !== "-") break;
      index += 1;
      const right = parseTerm();
      value = op === "+" ? addMoney(value, right) : subtractMoney(value, right);
    }
    return value;
  };

  const parseTerm = (): number => {
    let value = parseFactor();
    while (index < sanitized.length) {
      const op = sanitized[index];
      if (op !== "*" && op !== "/") break;
      index += 1;
      const right = parseFactor();
      if (op === "/") {
        if (right === 0) return NaN;
        value /= right;
      } else {
        value *= right;
      }
    }
    return value;
  };

  const parseFactor = (): number => {
    if (index >= sanitized.length) return NaN;
    const ch = sanitized[index];
    if (ch === "+" || ch === "-") {
      index += 1;
      const val = parseFactor();
      return ch === "-" ? -val : val;
    }
    if (ch === "(") {
      index += 1;
      const val = parseExpression();
      if (sanitized[index] !== ")") return NaN;
      index += 1;
      return val;
    }
    const start = index;
    let hasDot = false;
    while (index < sanitized.length) {
      const c = sanitized[index];
      if (c >= "0" && c <= "9") {
        index += 1;
      } else if (c === "." && !hasDot) {
        hasDot = true;
        index += 1;
      } else {
        break;
      }
    }
    if (index === start) return NaN;
    return Number(sanitized.slice(start, index));
  };

  const result = parseExpression();
  if (index !== sanitized.length || !Number.isFinite(result)) {
    return 0;
  }
  return normalizeMoney(result);
};

interface UseCalculatorKeypadOptions {
  initialFocus?: boolean;
  onClearAmountError?: () => void;
}

export function useCalculatorKeypad({
  initialFocus = true,
  onClearAmountError,
}: UseCalculatorKeypadOptions = {}) {
  const [amountStr, setAmountStrState] = useState("");
  const [selection, setSelectionState] = useState<AmountSelection>({ start: 0, end: 0 });
  const [showKeypad, setShowKeypad] = useState<boolean>(initialFocus);
  const [isKeypadMounted, setIsKeypadMounted] = useState<boolean>(initialFocus);
  const [amountFocused, setAmountFocused] = useState<boolean>(initialFocus);

  const amountStrRef = useRef("");
  const selectionRef = useRef<AmountSelection>({ start: 0, end: 0 });
  const pendingProgrammaticSelRef = useRef<{ sel: AmountSelection; ts: number } | null>(null);
  const amountInputRef = useRef<TextInput>(null);

  const keypadTranslateY = useRef(
    new Animated.Value(initialFocus ? 0 : KEYPAD_HEIGHT),
  ).current;
  const keypadOpacity = useRef(
    new Animated.Value(initialFocus ? 1 : 0),
  ).current;
  const cursorOpacity = useRef(new Animated.Value(1)).current;
  const showKeypadRef = useRef(showKeypad);

  const commitAmountAndCursor = useCallback((nextValue: string, nextCursor: number) => {
    const clampedPos = Math.max(0, Math.min(nextCursor, nextValue.length));
    const nextSel = { start: clampedPos, end: clampedPos };
    amountStrRef.current = nextValue;
    selectionRef.current = nextSel;
    pendingProgrammaticSelRef.current = { sel: nextSel, ts: Date.now() };
    setAmountStrState(nextValue);
    setSelectionState(nextSel);
  }, []);

  const setAmountStr = useCallback(
    (next: string | ((prev: string) => string)) => {
      const resolved =
        typeof next === "function" ? next(amountStrRef.current) : next;
      commitAmountAndCursor(resolved, resolved.length);
    },
    [commitAmountAndCursor],
  );

  const handleAmountSelectionChange = useCallback((nextSel: AmountSelection) => {
    const clamped = clampSelection(nextSel, amountStrRef.current.length);
    const pending = pendingProgrammaticSelRef.current;
    if (pending) {
      const age = Date.now() - pending.ts;
      if (clamped.start === pending.sel.start && clamped.end === pending.sel.end) {
        pendingProgrammaticSelRef.current = null;
        return;
      }
      if (age < 90) {
        // Ignore stale Android selection callback emitted while new text/selection is committing
        return;
      }
      pendingProgrammaticSelRef.current = null;
    }

    const prev = selectionRef.current;
    if (prev.start === clamped.start && prev.end === clamped.end) {
      return;
    }
    selectionRef.current = clamped;
    setSelectionState(clamped);
    if (showKeypadRef.current) {
      triggerHaptic("tick");
    }
  }, []);

  useEffect(() => {
    showKeypadRef.current = showKeypad;
  }, [showKeypad]);

  useEffect(() => {
    if (showKeypad) {
      const focusTimer = setTimeout(() => {
        amountInputRef.current?.focus();
      }, 30);
      const blinkAnimation = Animated.loop(
        Animated.sequence([
          Animated.timing(cursorOpacity, {
            toValue: 0,
            duration: 500,
            useNativeDriver: true,
          }),
          Animated.timing(cursorOpacity, {
            toValue: 1,
            duration: 500,
            useNativeDriver: true,
          }),
        ]),
      );
      blinkAnimation.start();
      return () => {
        clearTimeout(focusTimer);
        blinkAnimation.stop();
      };
    } else {
      amountInputRef.current?.blur();
      cursorOpacity.setValue(0);
    }
  }, [showKeypad, cursorOpacity]);

  useEffect(() => {
    setAmountFocused(showKeypad);
    if (showKeypad) {
      setIsKeypadMounted(true);
      Animated.parallel([
        Animated.spring(keypadTranslateY, {
          toValue: 0,
          damping: 22,
          stiffness: 220,
          mass: 0.8,
          useNativeDriver: true,
        }),
        Animated.timing(keypadOpacity, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(keypadTranslateY, {
          toValue: KEYPAD_HEIGHT,
          duration: 220,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(keypadOpacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) {
          setIsKeypadMounted(false);
        }
      });
    }
  }, [showKeypad, keypadTranslateY, keypadOpacity]);

  const hasMathOperator = /[+\-*/×÷]/.test(amountStr.slice(1));
  const evaluatedAmount = evaluateMath(amountStr);
  const amountDisplay = amountStr
    ? amountStr.replace(/\*/g, "×").replace(/\//g, "÷")
    : "0.00";
  const amountSelection = clampSelection(selection, amountStr.length);

  const handleEvaluateExpression = useCallback(() => {
    const current = amountStrRef.current;
    if (!current) return;
    const result = evaluateMath(current);
    if (result > 0) {
      const formatted = formatMoneyInput(result);
      commitAmountAndCursor(formatted, formatted.length);
    }
  }, [commitAmountAndCursor]);

  const handleKeypadPress = useCallback(
    (key: string) => {
      if (key === "=") {
        handleEvaluateExpression();
        return;
      }
      onClearAmountError?.();
      const { value, cursor } = applyKeypadInsert(
        amountStrRef.current,
        selectionRef.current,
        key,
      );
      commitAmountAndCursor(value, cursor);
    },
    [commitAmountAndCursor, handleEvaluateExpression, onClearAmountError],
  );

  const handleKeypadBackspace = useCallback(() => {
    const { value, cursor } = applyKeypadBackspace(
      amountStrRef.current,
      selectionRef.current,
    );
    commitAmountAndCursor(value, cursor);
  }, [commitAmountAndCursor]);

  const handleKeypadClear = useCallback(() => {
    commitAmountAndCursor("", 0);
  }, [commitAmountAndCursor]);

  return {
    KEYPAD_HEIGHT,
    amountStr,
    setAmountStr,
    amountInputRef,
    amountSelection,
    handleAmountSelectionChange,
    showKeypad,
    setShowKeypad,
    isKeypadMounted,
    setIsKeypadMounted,
    keypadTranslateY,
    keypadOpacity,
    amountFocused,
    setAmountFocused,
    cursorOpacity,
    showKeypadRef,
    hasMathOperator,
    evaluatedAmount,
    amountDisplay,
    handleKeypadPress,
    handleKeypadBackspace,
    handleKeypadClear,
    handleEvaluateExpression,
  };
}

export type CalculatorKeypadController = ReturnType<typeof useCalculatorKeypad>;
