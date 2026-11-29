import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ListMusic, Mic2, Save, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { cn, formatAudioSpecs, formatDuration, formatFileSize } from '@/lib/utils';
import { usePlayerStore, type RightPanelTab } from '@/stores/playerStore';
import { useCreatePlaylistMutation, useLyricsQuery } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export function RightDrawer() {
  const {
    queue,
    currentIndex,
    currentTrack,
    currentTime,
    rightPanelTab,
    setRightPanelTab,
    playTracks,
    removeFromQueue,
    moveQueueItem,
    clearQueue,
    seek,
  } = usePlayerStore();

  const createPlaylist = useCreatePlaylistMutation();
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');

  const { data: lyrics, isLoading: lyricsLoading } = useLyricsQuery(
    currentTrack?.id,
    currentTrack?.artist,
    currentTrack?.title,
  );

  const activeLineRef = useRef<HTMLButtonElement>(null);

  // Determine current synced lyric index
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
    if (rightPanelTab === 'lyrics' && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, rightPanelTab]);

  if (!rightPanelTab) return null;

  const handleSaveQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveName.trim() || queue.length === 0) return;
    await createPlaylist.mutateAsync({
      name: saveName.trim(),
      songIds: queue.map((s) => s.id),
    });
    setSaveName('');
    setSaveOpen(false);
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <Tabs
          value={rightPanelTab}
          onValueChange={(v) => setRightPanelTab(v as RightPanelTab)}
        >
          <TabsList>
            <TabsTrigger value="queue" className="gap-1.5">
              <ListMusic className="h-3 w-3" /> Queue
            </TabsTrigger>
            <TabsTrigger value="lyrics" className="gap-1.5">
              <Mic2 className="h-3 w-3" /> Lyrics
            </TabsTrigger>
            <TabsTrigger value="details" className="gap-1.5">
              <SlidersHorizontal className="h-3 w-3" /> Specs
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          onClick={() => setRightPanelTab(null)}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      {rightPanelTab === 'queue' && (
        <>
          <div className="flex items-center justify-between border-b border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
            <span className="font-mono">
              {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                disabled={queue.length === 0}
                onClick={() => setSaveOpen(true)}
              >
                <Save className="h-3 w-3" /> Save
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] text-zinc-400 hover:text-danger"
                disabled={queue.length === 0}
                onClick={clearQueue}
              >
                <Trash2 className="h-3 w-3" /> Clear
              </Button>
            </div>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div className="p-2">
            {queue.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-muted-foreground">
                <ListMusic className="mb-2 h-6 w-6 opacity-40" />
                Queue is empty
              </div>
            ) : (
              <div className="space-y-0.5">
                {queue.map((song, idx) => {
                  const active = idx === currentIndex;
                  return (
                    <div
                      key={`${song.id}-${idx}`}
                      className={cn(
                        'group flex items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent/60',
                        active && 'bg-accent',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => playTracks(queue, idx)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                      >
                        <Artwork
                          coverArtId={song.coverArt ?? song.albumId}
                          alt={song.title}
                          size={64}
                          className="h-8 w-8 shrink-0 rounded"
                        />
                        <div className="min-w-0 flex-1">
                          <p className={cn('truncate font-medium', active ? 'text-brand' : 'text-zinc-200')}>
                            {song.title}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {song.displayArtist ?? song.artist}
                          </p>
                        </div>
                      </button>

                      <div className="hidden items-center gap-0.5 group-hover:flex">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveQueueItem(idx, idx - 1)}
                          className="p-0.5 text-zinc-500 hover:text-zinc-100 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === queue.length - 1}
                          onClick={() => moveQueueItem(idx, idx + 1)}
                          className="p-0.5 text-zinc-500 hover:text-zinc-100 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFromQueue(idx)}
                          className="p-0.5 text-zinc-500 hover:text-danger cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground group-hover:hidden">
                        {formatDuration(song.duration)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            </div>
          </ScrollArea>
        </>
      )}

      {rightPanelTab === 'lyrics' && (
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-4">
          {!currentTrack ? (
            <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
              Play a track to view lyrics
            </div>
          ) : lyricsLoading ? (
            <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
              Loading lyrics...
            </div>
          ) : !lyrics || lyrics.line.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-xs text-muted-foreground">
              <Mic2 className="mb-2 h-6 w-6 opacity-40" />
              No lyrics available for this track
            </div>
          ) : (
            <div className="space-y-3 py-2">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-zinc-100">{currentTrack.title}</p>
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
                        lyrics.synced && line.start !== undefined && 'cursor-pointer hover:text-zinc-100',
                        isActive ? 'font-semibold text-foreground scale-[1.01]' : 'text-zinc-500',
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
      )}

      {rightPanelTab === 'details' && (
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-4">
          {!currentTrack ? (
            <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
              No active track
            </div>
          ) : (
            <div className="w-full min-w-0 space-y-4 text-xs">
              <div className="flex min-w-0 items-center gap-3">
                <Artwork
                  coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                  alt={currentTrack.title}
                  size={160}
                  className="h-16 w-16 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-zinc-100" title={currentTrack.title}>
                    {currentTrack.title}
                  </p>
                  <p className="truncate text-muted-foreground">
                    {currentTrack.displayArtist ?? currentTrack.artist}
                  </p>
                  <p className="truncate text-[11px] text-zinc-500">{currentTrack.album}</p>
                </div>
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-zinc-950/60 p-3 font-mono text-[11px]">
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
                  <p className="break-all rounded border border-border bg-zinc-950/60 p-2 font-mono text-[10px] text-zinc-400">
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
            <Input
              placeholder="Queue Snapshot..."
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              autoFocus
            />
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

function SpecRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/40 pb-1 last:border-none last:pb-0">
      <span className="shrink-0 text-zinc-500">{label}</span>
      <span className="min-w-0 truncate text-right text-zinc-200" title={value}>
        {value}
      </span>
    </div>
  );
}
