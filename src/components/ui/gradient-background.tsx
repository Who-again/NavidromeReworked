import type { GradientProps } from '@/components/ui/gradient';
import { Gradient } from '@/components/ui/gradient';
import { cn } from '@/lib/utils';

export type GradientBackgroundProps = GradientProps;

/**
 * Theme-aware hero and auth surface wrapper built on pure-CSS ShadCN Gradient.
 * Adds a contrast scrim so foreground typography stays crisp across Dark and Light themes.
 */
export function GradientBackground({
  className,
  children,
  ...props
}: GradientBackgroundProps) {
  return (
    <Gradient
      className={cn('relative isolate overflow-hidden', className)}
      {...props}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-br from-background/80 via-background/45 to-background/60"
      />
      {children}
    </Gradient>
  );
}
