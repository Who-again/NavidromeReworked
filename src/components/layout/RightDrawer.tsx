import { useEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ListMusic, Mic2, Save, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { cn, formatAudioSpecs, formatDuration, formatFileSize } from '@/lib/utils';
import { usePlayerStore, type RightPanelTab } from '@/stores/playerStore';
import { useCreatePlaylistMutation, useLyricsQuery } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function RightDrawer() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const storeRightPanelTab = usePlayerStore((s) => s.rightPanelTab);
  const setRightPanelTab = usePlayerStore((s) => s.setRightPanelTab);
  const jumpToQueueIndex = usePlayerStore((s) => s.jumpToQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const moveQueueItem = usePlayerStore((s) => s.moveQueueItem);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const [lastTab, setLastTab] = useState<NonNullable<RightPanelTab>>(
    storeRightPanelTab ?? 'queue',
  );

  useEffect(() => {
    if (storeRightPanelTab) {
      setLastTab(storeRightPanelTab);
    }
  }, [storeRightPanelTab]);

  const rightPanelTab = storeRightPanelTab ?? lastTab;

  const createPlaylist = useCreatePlaylistMutation();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');

  const handleSaveQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveName.trim() || queue.length === 0) return;
    try {
      await createPlaylist.mutateAsync({
        name: saveName.trim(),
        songIds: queue.map((s) => s.id),
      });
      setSaveName('');
      setSaveOpen(false);
    } catch {
      // Mutation onError handles toast notification
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-card-foreground">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <Tabs
          value={rightPanelTab}
          onValueChange={(v) => setRightPanelTab(v as RightPanelTab)}
        >
          <TabsList className="h-8">
            <TabsTrigger value="queue" className="gap-1.5 text-xs">
              <ListMusic className="size-3" /> Queue
            </TabsTrigger>
            <TabsTrigger value="lyrics" className="gap-1.5 text-xs">
              <Mic2 className="size-3" /> Lyrics
            </TabsTrigger>
            <TabsTrigger value="details" className="gap-1.5 text-xs">
              <SlidersHorizontal className="size-3" /> Specs
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          onClick={(e) => {
            e.currentTarget.blur();
            setRightPanelTab(null);
          }}
          aria-label="Close drawer"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      {rightPanelTab === 'queue' && (
        <QueueTabContent
          queue={queue}
          currentIndex={currentIndex}
          onSaveOpen={() => setSaveOpen(true)}
          onClearQueue={clearQueue}
          onJumpToQueueIndex={jumpToQueueIndex}
          onMoveQueueItem={moveQueueItem}
          onRemoveFromQueue={removeFromQueue}
        />
      )}

      {rightPanelTab === 'lyrics' && (
        <LyricsTabContent isOpen={storeRightPanelTab === 'lyrics'} />
      )}

      {rightPanelTab === 'details' && (
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-4">
            {!currentTrack ? (
              <Empty className="border-0 py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SlidersHorizontal />
                  </EmptyMedia>
                  <EmptyTitle className="text-xs">No active track</EmptyTitle>
                  <EmptyDescription className="text-[11px]">
                    Audio codec, sample rate, ReplayGain, and file path will appear here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="w-full min-w-0 space-y-4 text-xs">
                <div className="flex min-w-0 items-center gap-3">
                  <Artwork
                    coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                    alt={currentTrack.title}
                    size={160}
                    className="size-16 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-foreground" title={currentTrack.title}>
                      {currentTrack.title}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {currentTrack.displayArtist ?? currentTrack.artist}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground/80">{currentTrack.album}</p>
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3 font-mono text-[11px]">
                  <SpecRow label="Format" value={formatAudioSpecs(currentTrack)} />
                  <SpecRow label="Bitrate" value={currentTrack.bitRate ? `${currentTrack.bitRate} kbps` : '—'} />
                  <SpecRow
                    label="Sample Rate"
                    value={currentTrack.samplingRate ? `${currentTrack.samplingRate} Hz` : '—'}
                  />
                  <SpecRow
                    label="Bit Depth"
                    value={currentTrack.bitDepth ? `${currentTrack.bitDepth}-bit` : '—'}
                  />
                  <SpecRow
                    label="Channels"
                    value={currentTrack.channelCount ? String(currentTrack.channelCount) : '—'}
                  />
                  <SpecRow label="File Size" value={formatFileSize(currentTrack.size)} />
                  <SpecRow label="BPM" value={currentTrack.bpm ? String(currentTrack.bpm) : '—'} />
                  <SpecRow
                    label="Track Gain"
                    value={
                      currentTrack.replayGain?.trackGain !== undefined
                        ? `${currentTrack.replayGain.trackGain.toFixed(2)} dB`
                        : '—'
                    }
                  />
                  <SpecRow
                    label="Album Gain"
                    value={
                      currentTrack.replayGain?.albumGain !== undefined
                        ? `${currentTrack.replayGain.albumGain.toFixed(2)} dB`
                        : '—'
                    }
                  />
                </div>

                {currentTrack.path && (
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Server Path</p>
                    <p className="break-all rounded border border-border bg-background/60 p-2 font-mono text-[10px] text-muted-foreground">
                      {currentTrack.path}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </ScrollArea>
      )}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Save Queue as Playlist</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveQueue} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="save-queue-name">Playlist Name</FieldLabel>
              <Input
                id="save-queue-name"
                placeholder="Queue Snapshot..."
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                autoFocus
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSaveOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!saveName.trim() || createPlaylist.isPending}>
                Save ({queue.length} tracks)
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function QueueTabContent({
  queue,
  currentIndex,
  onSaveOpen,
  onClearQueue,
  onJumpToQueueIndex,
  onMoveQueueItem,
  onRemoveFromQueue,
}: {
  queue: ReturnType<typeof usePlayerStore.getState>['queue'];
  currentIndex: number;
  onSaveOpen: () => void;
  onClearQueue: () => void;
  onJumpToQueueIndex: (index: number) => void;
  onMoveQueueItem: (from: number, to: number) => void;
  onRemoveFromQueue: (index: number) => void;
}) {
  const scrollWrapperRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: queue.length,
    getScrollElement: () =>
      scrollWrapperRef.current?.querySelector<HTMLElement>(
        '[data-slot="scroll-area-viewport"], [data-radix-scroll-area-viewport]',
      ) ?? null,
    estimateSize: () => 46,
    overscan: 6,
    initialRect: { width: 320, height: 600 },
  });

  const measuredItems = rowVirtualizer.getVirtualItems();
  const virtualItems =
    measuredItems.length > 0 || queue.length === 0
      ? measuredItems
      : Array.from({ length: Math.min(queue.length, 20) }, (_, index) => ({
          index,
          start: index * 46,
          size: 46,
        }));

  return (
    <>
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            disabled={queue.length === 0}
            onClick={onSaveOpen}
          >
            <Save className="size-3" /> Save
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground hover:text-danger"
            disabled={queue.length === 0}
            onClick={onClearQueue}
          >
            <Trash2 className="size-3" /> Clear
          </Button>
        </div>
      </div>

      <div ref={scrollWrapperRef} className="flex min-h-0 flex-1 flex-col">
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-2">
            {queue.length === 0 ? (
              <Empty className="border-0 py-10">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ListMusic />
                  </EmptyMedia>
                  <EmptyTitle className="text-xs">Queue is empty</EmptyTitle>
                  <EmptyDescription className="text-[11px]">
                    Play an album, playlist, or track to populate the queue.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {virtualItems.map((virtualRow) => {
                  const idx = virtualRow.index;
                  const song = queue[idx];
                  if (!song) return null;
                  const active = idx === currentIndex;
                  return (
                    <div
                      key={`${song.id}-${idx}`}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      className="pb-0.5"
                    >
                      <div
                        className={cn(
                          'group flex h-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/60',
                          active && 'bg-accent',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => onJumpToQueueIndex(idx)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                        >
                          <Artwork
                            coverArtId={song.coverArt ?? song.albumId}
                            alt={song.title}
                            size={64}
                            className="size-8 shrink-0 rounded"
                          />
                          <div className="min-w-0 flex-1">
                            <p className={cn('truncate font-medium', active ? 'text-brand' : 'text-foreground')}>
                              {song.title}
                            </p>
                            <p className="truncate text-[11px] text-muted-foreground">
                              {song.displayArtist ?? song.artist}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onMoveQueueItem(idx, idx - 1)}
                            className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                            aria-label="Move up"
                          >
                            <ArrowUp className="size-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queue.length - 1}
                            onClick={() => onMoveQueueItem(idx, idx + 1)}
                            className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                            aria-label="Move down"
                          >
                            <ArrowDown className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveFromQueue(idx)}
                            className="p-0.5 text-muted-foreground hover:text-danger cursor-pointer"
                            aria-label="Remove from queue"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                        <span className="hidden sm:inline font-mono text-[10px] tabular-nums text-muted-foreground md:group-hover:hidden md:group-focus-within:hidden">
                          {formatDuration(song.duration)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ScrollArea>
      </div>
    </>
  );
}

function LyricsTabContent({ isOpen }: { isOpen: boolean }) {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const currentTime = usePlayerStore((s) => (isOpen ? s.currentTime : 0));
  const seek = usePlayerStore((s) => s.seek);

  const { data: lyrics, isLoading: lyricsLoading } = useLyricsQuery(
    currentTrack?.id,
    currentTrack?.artist,
    currentTrack?.title,
  );

  const activeLineRef = useRef<HTMLButtonElement>(null);

  const currentMs = currentTime * 1000;
  let activeLyricIndex = -1;
  if (lyrics?.synced && lyrics.line.length > 0) {
    for (let i = 0; i < lyrics.line.length; i++) {
      const start = lyrics.line[i].start;
      if (start !== undefined && start <= currentMs + 150) {
        activeLyricIndex = i;
      }
    }
  }

  useEffect(() => {
    if (isOpen && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, isOpen]);

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="p-4">
        {!currentTrack ? (
          <Empty className="border-0 py-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Mic2 />
              </EmptyMedia>
              <EmptyTitle className="text-xs">No active track</EmptyTitle>
              <EmptyDescription className="text-[11px]">
                Start playing a song to view synced or plain lyrics.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : lyricsLoading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Spinner /> Loading lyrics...
          </div>
        ) : !lyrics || lyrics.line.length === 0 ? (
          <Empty className="border-0 py-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Mic2 />
              </EmptyMedia>
              <EmptyTitle className="text-xs">No lyrics available</EmptyTitle>
              <EmptyDescription className="text-[11px]">
                No synced or embedded lyrics were found for {currentTrack.title}.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="space-y-3 py-2">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-foreground">{currentTrack.title}</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {currentTrack.displayArtist ?? currentTrack.artist}
                </p>
              </div>
              <Badge variant={lyrics.synced ? 'success' : 'secondary'} className="text-[10px]">
                {lyrics.synced ? 'Synced' : 'Plain'}
              </Badge>
            </div>
            <div className="space-y-2.5">
              {lyrics.line.map((line, i) => {
                const isActive = lyrics.synced && i === activeLyricIndex;
                return (
                  <button
                    key={i}
                    ref={isActive ? activeLineRef : undefined}
                    type="button"
                    disabled={!lyrics.synced || line.start === undefined}
                    onClick={() => {
                      if (line.start !== undefined) seek(line.start / 1000);
                    }}
                    className={cn(
                      'block w-full text-left text-sm leading-relaxed transition-all',
                      lyrics.synced && line.start !== undefined && 'cursor-pointer hover:text-foreground',
                      isActive ? 'font-semibold text-foreground scale-[1.01]' : 'text-muted-foreground/75',
                    )}
                  >
                    {line.value || '···'}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </ScrollArea>
  );
}

function SpecRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/40 pb-1 last:border-none last:pb-0">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right text-foreground" title={value}>
        {value}
      </span>
    </div>
  );
}
