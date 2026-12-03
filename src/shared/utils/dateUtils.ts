import {
  addDays,
  addMonths,
  addYears,
  format as formatDateFns,
  isSameDay as isSameDayFns,
  isValid as isValidFns,
  parseISO,
  startOfDay,
  subDays,
  subMonths,
  subYears,
} from "date-fns";

export type DateManipulateUnit = "day" | "days" | "month" | "months" | "year" | "years";

const normalizeFormatPattern = (pattern: string): string =>
  pattern.replace(/YYYY/g, "yyyy").replace(/DD/g, "dd");

/**
 * Centralized date utility functions for consistent date handling across the app.
 */
export class DateUtils {
  static readonly DB_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";
  static readonly DISPLAY_FORMAT = "MMM dd, yyyy";
  static readonly INPUT_FORMAT = "yyyy-MM-dd";

  static parse(input: Date | string | number | null | undefined): Date | null {
    if (input === null || input === undefined || input === "") return null;

    try {
      if (input instanceof Date) {
        return isValidFns(input) ? input : null;
      }
      if (typeof input === "number") {
        const fromEpoch = new Date(input);
        return isValidFns(fromEpoch) ? fromEpoch : null;
      }
      const isoParsed = parseISO(input);
      if (isValidFns(isoParsed)) {
        return isoParsed;
      }
      const fallbackParsed = new Date(input);
      return isValidFns(fallbackParsed) ? fallbackParsed : null;
    } catch {
      return null;
    }
  }

  static toDate(input: Date | string | number | null | undefined, fallback?: Date): Date {
    const parsed = DateUtils.parse(input);
    return parsed ?? fallback ?? new Date();
  }

  static toISOString(input: Date | string | number | null | undefined, fallback?: Date): string {
    return DateUtils.toDate(input, fallback).toISOString();
  }

  static formatDisplay(input: Date | string | number | null | undefined, customFormat?: string): string {
    const parsed = DateUtils.parse(input);
    if (!parsed) return "Invalid Date";

    const pattern = customFormat
      ? normalizeFormatPattern(customFormat)
      : DateUtils.DISPLAY_FORMAT;
    return formatDateFns(parsed, pattern);
  }

  static formatInput(input: Date | string | number | null | undefined): string {
    const parsed = DateUtils.parse(input) ?? new Date();
    return formatDateFns(parsed, DateUtils.INPUT_FORMAT);
  }

  static fromInput(dateString: string, timeString?: string): Date {
    if (timeString) {
      const parsed = DateUtils.parse(`${dateString}T${timeString}`);
      return parsed ?? new Date();
    }
    const parsed = DateUtils.parse(dateString);
    return parsed ? startOfDay(parsed) : new Date();
  }

  /**
   * Parses a transaction date input while NEVER collapsing date-only strings
   * ("YYYY-MM-DD") or midnight placeholders into 00:00 UTC / hardcoded 12:00.
   * Uses explicit local `timeInput` ("HH:MM") when provided, otherwise preserves
   * real timestamps or applies the current local time of day.
   */
  static parseTransactionDate(
    dateInput?: Date | string | number | null,
    timeInput?: string,
    referenceDate?: Date,
  ): Date {
    const now = referenceDate ? new Date(referenceDate.getTime()) : new Date();

    const parsedTime = (() => {
      if (typeof timeInput !== "string") return null;
      const match = timeInput.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
      if (!match) return null;
      return {
        hours: parseInt(match[1], 10),
        minutes: parseInt(match[2], 10),
        seconds: match[3] ? parseInt(match[3], 10) : 0,
      };
    })();

    const applyClock = (year: number, monthIndex: number, day: number): Date => {
      if (parsedTime) {
        return new Date(year, monthIndex, day, parsedTime.hours, parsedTime.minutes, parsedTime.seconds, 0);
      }
      return new Date(
        year,
        monthIndex,
        day,
        now.getHours(),
        now.getMinutes(),
        now.getSeconds(),
        now.getMilliseconds(),
      );
    };

    if (dateInput === null || dateInput === undefined || dateInput === "") {
      return applyClock(now.getFullYear(), now.getMonth(), now.getDate());
    }

    if (dateInput instanceof Date) {
      if (!isValidFns(dateInput)) {
        return applyClock(now.getFullYear(), now.getMonth(), now.getDate());
      }
      if (parsedTime) {
        return applyClock(dateInput.getFullYear(), dateInput.getMonth(), dateInput.getDate());
      }
      return new Date(dateInput.getTime());
    }

    if (typeof dateInput === "number") {
      const fromEpoch = new Date(dateInput);
      if (!isValidFns(fromEpoch)) {
        return applyClock(now.getFullYear(), now.getMonth(), now.getDate());
      }
      return parsedTime
        ? applyClock(fromEpoch.getFullYear(), fromEpoch.getMonth(), fromEpoch.getDate())
        : fromEpoch;
    }

    const trimmed = String(dateInput).trim();
    const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnlyMatch) {
      const year = parseInt(dateOnlyMatch[1], 10);
      const monthIndex = parseInt(dateOnlyMatch[2], 10) - 1;
      const day = parseInt(dateOnlyMatch[3], 10);
      const localDate = applyClock(year, monthIndex, day);
      if (isValidFns(localDate)) return localDate;
    }

    const utcMidnightMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.000)?Z$/i);
    if (utcMidnightMatch) {
      const year = parseInt(utcMidnightMatch[1], 10);
      const monthIndex = parseInt(utcMidnightMatch[2], 10) - 1;
      const day = parseInt(utcMidnightMatch[3], 10);
      const localDate = applyClock(year, monthIndex, day);
      if (isValidFns(localDate)) return localDate;
    }

    const parsed = DateUtils.parse(trimmed);
    if (parsed && isValidFns(parsed)) {
      if (parsedTime) {
        return applyClock(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
      }
      return parsed;
    }

    return applyClock(now.getFullYear(), now.getMonth(), now.getDate());
  }

  static isValid(input: Date | string | number | null | undefined): boolean {
    return DateUtils.parse(input) !== null;
  }

  static now(): string {
    return new Date().toISOString();
  }

  static today(): Date {
    return startOfDay(new Date());
  }

  static add(input: Date | string | number, amount: number, unit: DateManipulateUnit): Date {
    const base = DateUtils.parse(input) ?? new Date();
    switch (unit) {
      case "day":
      case "days":
        return addDays(base, amount);
      case "month":
      case "months":
        return addMonths(base, amount);
      case "year":
      case "years":
        return addYears(base, amount);
    }
  }

  static subtract(input: Date | string | number, amount: number, unit: DateManipulateUnit): Date {
    const base = DateUtils.parse(input) ?? new Date();
    switch (unit) {
      case "day":
      case "days":
        return subDays(base, amount);
      case "month":
      case "months":
        return subMonths(base, amount);
      case "year":
      case "years":
        return subYears(base, amount);
    }
  }

  static isSameDay(date1: Date | string | number, date2: Date | string | number): boolean {
    const parsed1 = DateUtils.parse(date1);
    const parsed2 = DateUtils.parse(date2);
    if (!parsed1 || !parsed2) return false;
    return isSameDayFns(parsed1, parsed2);
  }
}

export const formatDate = DateUtils.formatDisplay;
export const formatDateInput = DateUtils.formatInput;
export const parseDate = DateUtils.parse;
export const isValidDate = DateUtils.isValid;
export const toISOString = DateUtils.toISOString;
export const fromDateInput = DateUtils.fromInput;
export const parseTransactionDate = DateUtils.parseTransactionDate;
