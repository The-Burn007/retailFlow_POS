import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ImageOff, Package } from 'lucide-react';
import type { ProductRecord, SupportedLocale } from '../../shared/types.ts';
import { formatEurCents } from '../../shared/format.ts';
import { RF_EASE } from '../../components/ui/MotionPrimitives.tsx';

interface PosProductTileProps {
  product: ProductRecord;
  locale: SupportedLocale;
  inCartQty: number;
  justAdded: boolean;
  outOfStock: boolean;
  isLowStock: boolean;
  disabled: boolean;
  outOfStockLabel: string;
  unitsShortLabel: string;
  onSelect: (product: ProductRecord) => void;
}

export function PosProductTile({
  product,
  locale,
  inCartQty,
  justAdded,
  outOfStock,
  isLowStock,
  disabled,
  outOfStockLabel,
  unitsShortLabel,
  onSelect,
}: PosProductTileProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);

  useEffect(() => {
    setImageFailed(false);
    setImageLoaded(false);
  }, [product.imageUrl]);

  const hasValidImage = Boolean(product.imageUrl && !imageFailed);
  const isInteractive = !disabled && !outOfStock;
  const priceText = formatEurCents(product.unitPriceCents, locale);

  const ariaLabel = [
    product.name,
    priceText,
    outOfStock
      ? outOfStockLabel
      : inCartQty > 0
        ? locale === 'es'
          ? `${inCartQty} en el ticket`
          : `${inCartQty} in cart`
        : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <motion.button
      type="button"
      disabled={!isInteractive}
      aria-label={ariaLabel}
      aria-pressed={inCartQty > 0}
      whileHover={isInteractive ? { y: -2 } : undefined}
      whileTap={isInteractive ? { scale: 0.985 } : undefined}
      initial={{ opacity: 0.75 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.14, ease: RF_EASE }}
      onClick={() => onSelect(product)}
      className={`group relative w-full rounded-[12px] border text-left overflow-hidden flex flex-col transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${
        !isInteractive
          ? 'border-line bg-surface-subtle/60 opacity-65 cursor-not-allowed'
          : inCartQty > 0
            ? 'border-brand ring-1 ring-brand/25 bg-surface rf-card-shadow hover:rf-card-shadow-hover'
            : 'border-line bg-surface rf-card-shadow hover:rf-card-shadow-hover hover:border-brand/55'
      }`}
    >
      {/* 1. Large Product Photograph — Dominant 5:4 visual area (~72% of tile height) */}
      <div className="relative w-full aspect-[5/4] bg-surface-subtle overflow-hidden shrink-0">
        {hasValidImage ? (
          <>
            {!imageLoaded ? (
              <div className="absolute inset-0 rf-skeleton" aria-hidden="true" />
            ) : null}
            <img
              src={product.imageUrl ?? undefined}
              alt={product.name}
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
              onLoad={() => setImageLoaded(true)}
              onError={() => setImageFailed(true)}
              className={`w-full h-full object-cover object-center transition-all duration-200 ease-out ${
                imageLoaded ? 'opacity-100' : 'opacity-0'
              } ${outOfStock ? 'grayscale opacity-70' : 'group-hover:scale-[1.035]'}`}
            />
          </>
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-surface-subtle via-canvas to-highlight-soft/55 flex flex-col items-center justify-center gap-2 px-4">
            <div className="w-14 h-14 rounded-[12px] bg-surface/95 border border-line text-brand/75 flex items-center justify-center shadow-[0_2px_8px_rgba(67,31,24,0.05)] transition-transform duration-200 group-hover:scale-105">
              {imageFailed ? (
                <ImageOff className="w-6 h-6" aria-hidden="true" />
              ) : (
                <Package className="w-6 h-6" aria-hidden="true" />
              )}
            </div>
            <span className="text-[11px] font-medium text-ink-muted/85">
              {locale === 'es' ? 'Sin imagen' : 'No image'}
            </span>
          </div>
        )}

        {/* Selected quantity indicator */}
        {inCartQty > 0 ? (
          <motion.span
            key={`${product.id}-qty-${inCartQty}`}
            initial={{ scale: 0.78, opacity: 0.75 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.16, ease: RF_EASE }}
            className="absolute top-2.5 right-2.5 min-w-7 h-7 px-2 rounded-[8px] bg-brand text-highlight text-xs font-bold rf-tabular flex items-center justify-center shadow-[0_3px_10px_rgba(35,25,23,0.3)]"
          >
            {inCartQty}
          </motion.span>
        ) : null}

        {/* Brief non-blocking add-to-cart visual confirmation */}
        <AnimatePresence>
          {justAdded ? (
            <motion.span
              key={`${product.id}-added`}
              initial={{ opacity: 0, scale: 0.82 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92 }}
              transition={{ duration: 0.15, ease: RF_EASE }}
              aria-hidden="true"
              className="absolute top-2.5 left-2.5 h-7 px-2 rounded-[8px] bg-highlight text-brand border border-highlight-border text-xs font-bold inline-flex items-center gap-1 shadow-[0_3px_10px_rgba(35,25,23,0.18)]"
            >
              <Check className="w-3.5 h-3.5" />
              <span>+1</span>
            </motion.span>
          ) : null}
        </AnimatePresence>

        {/* Out-of-stock scrim bar (shown only when unavailable) */}
        {outOfStock ? (
          <div className="absolute inset-x-0 bottom-0 bg-ink/80 text-white px-3 py-1.5 text-[11px] font-semibold tracking-wide">
            {outOfStockLabel}
          </div>
        ) : null}
      </div>

      {/* 2. Price -> 3. Concise Two-Line Name -> 4. Low-Stock Indicator Only When Useful */}
      <div
        className={`flex-1 flex flex-col justify-between gap-1.5 p-3 sm:p-3.5 border-t transition-colors duration-150 ${
          inCartQty > 0
            ? 'bg-highlight-soft/75 border-highlight-border/80'
            : 'bg-surface border-line/70'
        }`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-heading text-[18px] sm:text-[19px] font-bold rf-tabular text-brand leading-none tracking-tight">
            {priceText}
          </span>

          {!outOfStock && isLowStock ? (
            <span className="text-[11px] font-semibold rf-tabular text-status-warn shrink-0">
              {product.stockQuantity} {unitsShortLabel}
            </span>
          ) : null}
        </div>

        <p className="text-[13px] sm:text-[13.5px] font-medium text-ink leading-snug line-clamp-2 min-h-[2.4rem]">
          {product.name}
        </p>
      </div>
    </motion.button>
  );
}

interface PosCartThumbnailProps {
  imageUrl?: string | null;
  name: string;
}

export function PosCartThumbnail({ imageUrl, name }: PosCartThumbnailProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [imageUrl]);

  if (imageUrl && !failed) {
    return (
      <img
        src={imageUrl}
        alt={name}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-10 h-10 rounded-[8px] object-cover object-center border border-line bg-surface-subtle shrink-0"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="w-10 h-10 rounded-[8px] border border-line bg-surface-subtle text-brand/70 flex items-center justify-center shrink-0"
    >
      <Package className="w-4 h-4" />
    </div>
  );
}
