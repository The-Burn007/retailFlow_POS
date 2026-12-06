import { useState } from 'react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { designTokens } from '../../design-system/tokens.ts';
import { formatEurCents, parseEurToCents } from '../../shared/format.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { Modal } from '../../components/ui/Modal.tsx';

const swatches = [
  { key: 'brand', es: 'Marrón arcilla', en: 'Clay Brown', hex: designTokens.colors.brand },
  { key: 'highlight', es: 'Mantequilla suave', en: 'Soft Butter', hex: designTokens.colors.highlight },
  { key: 'canvas', es: 'Fondo marfil cálido', en: 'Warm Ivory Canvas', hex: designTokens.colors.canvas },
  { key: 'surface', es: 'Superficie tarjeta', en: 'Card Surface', hex: designTokens.colors.surface },
  { key: 'line', es: 'Borde cálido', en: 'Warm Hairline', hex: designTokens.colors.border },
  { key: 'ink', es: 'Texto principal', en: 'Primary Ink', hex: designTokens.colors.ink },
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
            <div key={swatch.key} className="space-y-2">
              <div
                className="h-16 rounded-[12px] border border-line rf-card-shadow transition-transform duration-150 hover:-translate-y-0.5"
                style={{ backgroundColor: swatch.hex }}
                aria-hidden="true"
              />
              <div>
                <p className="text-xs font-semibold text-ink">
                  {locale === 'es' ? swatch.es : swatch.en}
                </p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title={t.designSystem.typographyTitle}>
          <div className="space-y-4">
            <div>
              <p className="text-xs text-ink-muted">
                {locale === 'es' ? 'Títulos principales' : 'Headings'}
              </p>
              <p className="font-heading text-2xl font-bold text-brand tracking-tight mt-0.5">
                {locale === 'es'
                  ? 'RetailFlow POS — Gestión de tienda'
                  : 'RetailFlow POS — Shop Operations'}
              </p>
            </div>
            <div className="pt-3 border-t border-line/70">
              <p className="text-xs text-ink-muted">
                {locale === 'es' ? 'Texto de lectura' : 'Body text'}
              </p>
              <p className="text-sm text-ink mt-0.5 leading-relaxed">
                {locale === 'es'
                  ? 'Interfaz limpia y cómoda para trabajar todo el día en caja, catálogo, inventario e informes, tanto en escritorio como en pantalla táctil.'
                  : 'Clean, comfortable interface designed for all-day use across checkout, catalogue, inventory, and reports on desktop and touchscreens.'}
              </p>
            </div>
            <div className="pt-3 border-t border-line/70">
              <p className="text-xs text-ink-muted">
                {locale === 'es' ? 'Formato de importes (EUR)' : 'Amount format (EUR)'}
              </p>
              <p className="font-heading rf-tabular text-xl font-bold text-brand mt-0.5">
                {formatEurCents(parsedCents ?? 0, locale)}
              </p>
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
              <Button variant="highlight" onClick={() => setSampleEur('24,90')}>
                24,90 €
              </Button>
              <Button variant="secondary" onClick={() => setSampleEur('18,50')}>
                18,50 €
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
                  ? `${t.designSystem.sampleInputHint}: ${formatEurCents(parsedCents, locale)}`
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
