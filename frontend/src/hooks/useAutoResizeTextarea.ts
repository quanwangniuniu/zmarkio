"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

type UseAutoResizeTextareaOptions = {
  enabled?: boolean;
  minHeight?: number;
  /** Add the border to scrollHeight; needed when the field can scroll (border-box sizing). */
  includeBorder?: boolean;
};

export function useAutoResizeTextarea(
  value: string | null | undefined,
  options: UseAutoResizeTextareaOptions = {}
) {
  const { enabled = true, minHeight = 0, includeBorder = false } = options;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resizeTextarea = useCallback(() => {
    if (!enabled) return;
    const textarea = textareaRef.current;
    if (!textarea) return;

    textarea.style.height = "auto";
    const border = includeBorder ? textarea.offsetHeight - textarea.clientHeight : 0;
    const nextHeight = Math.max(textarea.scrollHeight + border, minHeight);
    textarea.style.height = `${nextHeight}px`;
  }, [enabled, minHeight, includeBorder]);

  useLayoutEffect(() => {
    resizeTextarea();
  }, [resizeTextarea, value]);

  return { textareaRef, resizeTextarea };
}

export default useAutoResizeTextarea;
