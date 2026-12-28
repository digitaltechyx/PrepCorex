"use client"

import { useToast } from "@/hooks/use-toast"
import { useOrganization } from "@/hooks/use-organization"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"
import { cn } from "@/lib/utils"

export function Toaster() {
  const { toasts } = useToast()
  const { isMaster } = useOrganization()
  const centerToasts = !isMaster

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        return (
          <Toast
            key={id}
            {...props}
            className={cn(
              props.className,
              centerToasts &&
                "data-[state=open]:slide-in-from-bottom-0 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-right-0 data-[state=closed]:zoom-out-95"
            )}
          >
            <div className="grid gap-1">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose />
          </Toast>
        )
      })}
      <ToastViewport
        className={
          centerToasts
            ? "left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 flex-col items-stretch justify-center p-0 sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 md:max-w-[420px]"
            : undefined
        }
      />
    </ToastProvider>
  )
}
