import { useState } from 'react';
import { ExternalLink, Pause, Play, Plus, Radio, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { safeExternalUrl } from '@/lib/utils';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useRadioMutations, useRadioStationsQuery } from '@/lib/subsonic/queries';
import { usePlayerStore } from '@/stores/playerStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

export function RadioView() {
  const { ctx: moduleCtx } = useModuleContext();
  const canManageStations = !moduleCtx.isNativeApi || moduleCtx.isAdmin;
  const { data: stations = [], isLoading } = useRadioStationsQuery();
  const { create, remove } = useRadioMutations();
  const radioStation = usePlayerStore((s) => s.radioStation);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playRadio = usePlayerStore((s) => s.playRadio);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [homepageUrl, setHomepageUrl] = useState('');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !streamUrl.trim()) return;
    try {
      await create.mutateAsync({
        name: name.trim(),
        streamUrl: streamUrl.trim(),
        homepageUrl: homepageUrl.trim() || undefined,
      });
      setName('');
      setStreamUrl('');
      setHomepageUrl('');
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add radio station');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Internet Radio</h1>
          <p className="text-xs text-muted-foreground">Manage and stream live radio URLs saved on Navidrome</p>
        </div>
        {canManageStations && (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus className="h-3.5 w-3.5" /> Add Station
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="text-xs text-muted-foreground">Loading stations...</div>
      ) : stations.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Radio />
            </EmptyMedia>
            <EmptyTitle>No internet radio stations configured</EmptyTitle>
            <EmptyDescription>Add a stream URL to listen to live internet radio.</EmptyDescription>
          </EmptyHeader>
          {canManageStations && (
            <EmptyContent>
              <Button size="sm" onClick={() => setOpen(true)}>
                <Plus className="size-3.5" /> Add Station
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {stations.map((st) => {
            const active = radioStation?.id === st.id;
            const activePlaying = active && isPlaying;
            const safeHomepage = safeExternalUrl(st.homePageUrl);
            return (
              <Card key={st.id} className={active ? 'border-zinc-500' : undefined}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="truncate text-sm">{st.name}</CardTitle>
                      <CardDescription className="mt-1 truncate font-mono text-[11px]">
                        {st.streamUrl}
                      </CardDescription>
                    </div>
                    <Button
                      size="icon"
                      variant={active ? 'default' : 'secondary'}
                      className="h-8 w-8 shrink-0 rounded-full"
                      aria-label={activePlaying ? `Pause ${st.name}` : `Play ${st.name}`}
                      onClick={() => (active ? togglePlay() : playRadio(st))}
                    >
                      {activePlaying ? (
                        <Pause className="h-3.5 w-3.5 fill-current" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                      )}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="flex items-center justify-between pt-0">
                  {safeHomepage ? (
                    <a
                      href={safeHomepage}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      Website <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">Live Stream</span>
                  )}
                  {canManageStations && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-danger"
                      aria-label={`Delete ${st.name}`}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(st.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {canManageStations && (
        <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Radio Station</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAdd} className="space-y-3">
            <Field>
              <FieldLabel htmlFor="radio-name">Station Name</FieldLabel>
              <Input id="radio-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="SomaFM Groove Salad" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="radio-url">Stream URL</FieldLabel>
              <Input id="radio-url" value={streamUrl} onChange={(e) => setStreamUrl(e.target.value)} placeholder="https://ice1.somafm.com/groovesalad-128-mp3" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="radio-home">Homepage URL (optional)</FieldLabel>
              <Input id="radio-home" value={homepageUrl} onChange={(e) => setHomepageUrl(e.target.value)} placeholder="https://somafm.com" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                Save Station
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      )}
    </div>
  );
}
