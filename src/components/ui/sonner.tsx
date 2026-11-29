import { Toaster as Sonner, type ToasterProps } from 'sonner';
import { useSettingsStore } from '@/stores/settingsStore';

const Toaster = ({ ...props }: ToasterProps) => {
  const themeMode = useSettingsStore((s) => s.resolvedTheme.mode);

  return (
    <Sonner
      theme={themeMode}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            'group toast bg-popover text-popover-foreground border border-border shadow-lg rounded-lg font-sans',
          description: 'text-muted-foreground text-xs',
          actionButton: 'bg-primary text-primary-foreground',
          cancelButton: 'bg-muted text-muted-foreground',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
