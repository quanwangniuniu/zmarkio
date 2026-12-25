"use client"

import * as React from "react"
import * as RovingFocusPrimitive from "@radix-ui/react-roving-focus"

import { cn } from "@/lib/utils"

const RovingFocusGroup = RovingFocusPrimitive.Root

const RovingFocusItem = React.forwardRef<
  React.ElementRef<typeof RovingFocusPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RovingFocusPrimitive.Item>
>(({ className, ...props }, ref) => (
  <RovingFocusPrimitive.Item
    ref={ref}
    className={cn(
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3CCED7]",
      className
    )}
    {...props}
  />
))
RovingFocusItem.displayName = "RovingFocusItem"

export { RovingFocusGroup, RovingFocusItem }