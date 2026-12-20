import { useSyncExternalStore } from 'react';
import { PictureInPicture2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  isMiniPlayerOpen,
  isMiniPlayerSupported,
  subscribeMiniPlayerState,
  toggleMiniPlayer,
} from '@/lib/audio/miniPlayer';
import { cn } from '@/lib/utils';

export interface MiniPlayerButtonProps {
  className?: string;
  size?: 'icon' | 'icon-sm' | 'icon-xs' | 'sm' | 'default';
  showLabel?: boolean;
}

export function MiniPlayerButton({
  className,
  size = 'icon-sm',
  showLabel = false,
}: MiniPlayerButtonProps) {
  const isOpen = useSyncExternalStore(
    subscribeMiniPlayerState,
    isMiniPlayerOpen,
    () => false,
  );
  const supported = isMiniPlayerSupported();

  const label = isOpen
    ? 'Close mini-player'
    : supported
      ? 'Open mini-player (PiP)'
      : 'Open pop-out mini-player';

  const handleClick = () => {
    void toggleMiniPlayer();
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={showLabel && size.startsWith('icon') ? 'sm' : size}
          onClick={handleClick}
          aria-pressed={isOpen}
          aria-label={label}
          className={cn(
            isOpen
              ? 'bg-brand/15 text-brand hover:bg-brand/20 hover:text-brand'
              : 'text-muted-foreground hover:text-foreground',
            className,
          )}
        >
          <PictureInPicture2 className="size-4" />
          {showLabel && <span>Mini-Player</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
