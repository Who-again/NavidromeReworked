import * as React from 'react';
import { PanelGroup, Panel, PanelResizeHandle } from 'react-resizable-panels';
import { cn } from '@/lib/utils';

const ResizablePanelGroup = ({ className, ...props }: React.ComponentProps<typeof PanelGroup>) => (
  <PanelGroup
    className={cn('flex h-full w-full data-[panel-group-direction=vertical]:flex-col', className)}
    {...props}
  />
);

const ResizablePanel = Panel;

const ResizableHandle = ({
  withHandle = false,
  className,
  ...props
}: React.ComponentProps<typeof PanelResizeHandle> & { withHandle?: boolean }) => (
  <PanelResizeHandle
    className={cn(
      'group relative flex w-2 items-center justify-center bg-transparent transition-colors focus-visible:outline-none',
      className,
    )}
    {...props}
  >
    <div
      className={cn(
        'z-10 h-10 w-1 rounded-full transition-colors group-hover:bg-zinc-700 group-data-[resize-handle-active]:bg-brand/70',
        withHandle ? 'bg-zinc-800' : 'bg-transparent',
      )}
    />
  </PanelResizeHandle>
);

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
