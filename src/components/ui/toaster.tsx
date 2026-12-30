"use client"

import { AlertCircle, CheckCircle2 } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/hooks/use-auth"
import { useOrganization } from "@/hooks/use-organization"
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants"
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
  const { userProfile } = useAuth()
  const { organization, isMaster } = useOrganization()
  const centerToasts =
    isWhiteLabelOrganizationId(userProfile?.organizationId) ||
    (!isMaster && isWhiteLabelOrganizationId(organization?.id))

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, variant, ...props }) {
        const destructive = variant === "destructive"
        return (
          <Toast
            key={id}
            variant={variant}
            centered={centerToasts}
            {...props}
          >
            {centerToasts ? (
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span
                  className={cn(
                    "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
                    destructive ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-600"
                  )}
                >
                  {destructive ? (
                    <AlertCircle className="h-4 w-4" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                </span>
                <div className="grid min-w-0 flex-1 gap-1">
                  {title && (
                    <ToastTitle className={cn("break-words", destructive ? "text-red-700" : "text-slate-900")}>
                      {title}
                    </ToastTitle>
                  )}
                  {description && (
                    <ToastDescription className="break-words text-slate-600 opacity-100">
                      {description}
                    </ToastDescription>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid gap-1">
                {title && <ToastTitle>{title}</ToastTitle>}
                {description && (
                  <ToastDescription>{description}</ToastDescription>
                )}
              </div>
            )}
            {action}
            <ToastClose centered={centerToasts} />
          </Toast>
        )
      })}
      <ToastViewport centered={centerToasts} />
    </ToastProvider>
  )
}
