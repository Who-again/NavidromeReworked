import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { cn } from '@/lib/utils';

export function Artwork({
  coverArtId,
  alt,
  size = 300,
  className,
}: {
  coverArtId?: string;
  alt: string;
  size?: number;
  className?: string;
}) {
  const client = useAuthStore((s) => s.getClient());
  const url = client?.getCoverArtUrl(coverArtId, size);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url || failed) {
    return (
      <div
        className={cn(
          'flex aspect-square items-center justify-center rounded-md border border-border bg-zinc-900 text-zinc-600',
          className,
        )}
      >
        <Disc3 className="h-1/3 w-1/3" />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={cn('aspect-square rounded-md border border-border/60 bg-zinc-900 object-cover', className)}
    />
  );
}
