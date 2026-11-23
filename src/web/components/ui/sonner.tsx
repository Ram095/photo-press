import type { CSSProperties } from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

/** shadcn's sonner Toaster, themed from the app's tokens (no next-themes: the app is light only). */
function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
