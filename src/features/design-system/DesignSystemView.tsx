import { useState } from 'react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { designTokens } from '../../design-system/tokens.ts';
import { formatEurCents, parseEurToCents } from '../../shared/format.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { Modal } from '../../components/ui/Modal.tsx';

const swatches = [
  { name: 'Sidebar Dark', token: '--color-sidebar', hex: designTokens.colors.sidebar },
  { name: 'Warm Canvas', token: '--color-canvas', hex: designTokens.colors.canvas },
  { name: 'Surface White', token: '--color-surface', hex: designTokens.colors.surface },
  { name: 'Brand Orange', token: '--color-brand', hex: designTokens.colors.brand },
  { name: 'Soft Highlight', token: '--color-highlight', hex: designTokens.colors.highlight },
  { name: 'Neutral Border', token: '--color-line', hex: designTokens.colors.border },
];

export function DesignSystemView() {
  const { locale, t } = useI18n();
  const [sampleEur, setSampleEur] = useState('24,90');
  const [modalOpen, setModalOpen] = useState(false);

  const parsedCents = parseEurToCents(sampleEur);

  return (
    <div className="space-y-6">
      <Card title={t.designSystem.paletteTitle}>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {swatches.map((swatch) => (
            <div key={swatch.token} className="space-y-2">
              <div
                className="h-16 rounded-[12px] border border-line"
                style={{ backgroundColor: swatch.hex }}
                aria-hidden="true"
              />
              <div>
                <p className="text-xs font-semibold text-ink">{swatch.name}</p>
                <p className="text-[11px] font-mono text-ink-muted">{swatch.hex}</p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title={t.designSystem.typographyTitle}>
          <div className="space-y-4">
            <div>
              <p className="text-xs text-ink-muted">Heading · Rubik SemiBold</p>
              <p className="font-heading text-2xl font-semibold text-ink mt-0.5">
                RetailFlow POS — Operaciones de Tienda
              </p>
            </div>
            <div className="pt-3 border-t border-line">
              <p className="text-xs text-ink-muted">Body · Nunito Sans Regular / Medium</p>
              <p className="text-sm text-ink mt-0.5 leading-relaxed">
                Warm-neutral surfaces, 10–14px corner radii, restrained shadows, and minimum 44px
                touch targets across desktop, tablet, and mobile.
              </p>
            </div>
            <div className="pt-3 border-t border-line">
              <p className="text-xs text-ink-muted">Tabular Numerals · JetBrains Mono</p>
              <p className="font-mono rf-tabular text-lg font-semibold text-ink mt-0.5">
                {formatEurCents(parsedCents ?? 0, locale)} · HOM-BOT-500 · 8410001000012
              </p>
            </div>
            <div className="pt-3 border-t border-line flex flex-wrap gap-3 text-xs font-mono text-ink-muted">
              <span>radius-sm: {designTokens.radii.sm}</span>
              <span>·</span>
              <span>radius-md: {designTokens.radii.md}</span>
              <span>·</span>
              <span>radius-lg: {designTokens.radii.lg}</span>
              <span>·</span>
              <span>touch: ≥{designTokens.layout.minTouchTargetPx}px</span>
            </div>
          </div>
        </Card>

        <Card
          title={t.designSystem.componentsTitle}
          subtitle={t.designSystem.interactiveDemoNote}
        >
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => setModalOpen(true)}>
                {t.designSystem.openSampleModal}
              </Button>
              <Button variant="highlight" onClick={() => setSampleEur('18,50')}>
                18,50 €
              </Button>
              <Button variant="secondary" onClick={() => setSampleEur('15,00')}>
                15,00 €
              </Button>
              <Button variant="ghost" onClick={() => setSampleEur('0,00')}>
                0,00 €
              </Button>
            </div>

            <TextField
              id="rf-ds-sample-eur"
              label={t.designSystem.sampleInputLabel}
              value={sampleEur}
              onChange={(e) => setSampleEur(e.target.value)}
              hint={
                parsedCents !== null
                  ? `${t.designSystem.sampleInputHint} → ${formatEurCents(parsedCents, locale)}`
                  : t.catalog.invalidPrice
              }
              error={parsedCents === null ? t.catalog.invalidPrice : undefined}
              className="font-mono rf-tabular"
            />
          </div>
        </Card>
      </div>

      <Modal
        open={modalOpen}
        title={t.designSystem.modalTitle}
        onClose={() => setModalOpen(false)}
        closeLabel={t.designSystem.close}
      >
        <p className="text-sm text-ink-muted leading-relaxed">{t.designSystem.modalBody}</p>
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={() => setModalOpen(false)}>
            {t.designSystem.close}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
