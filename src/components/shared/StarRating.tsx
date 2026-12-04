import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

export function StarRating({
  value = 0,
  onChange,
  size = 'sm',
}: {
  value?: number;
  onChange: (rating: number) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div
      className="inline-flex items-center gap-0.5"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {[1, 2, 3, 4, 5].map((star) => {
        const filled = star <= value;
        return (
          <button
            key={star}
            type="button"
            title={`Rate ${star} ${star === 1 ? 'star' : 'stars'}`}
            aria-label={`Rate ${star} ${star === 1 ? 'star' : 'stars'}`}
            onClick={() => onChange(value === star ? 0 : star)}
            className="p-0.5 text-zinc-600 transition-colors hover:text-amber-300 cursor-pointer"
          >
            <Star
              className={cn(
                size === 'sm' ? 'h-3 w-3' : 'h-4 w-4',
                filled ? 'fill-amber-400 text-amber-400' : 'text-zinc-600',
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
