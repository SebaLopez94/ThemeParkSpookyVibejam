import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRightLeft, Settings2, Trash2, X } from 'lucide-react';
import { BuildingType, GridPosition, RidePhase, SelectedBuildingInfo } from '../types';
import { useIsMobile } from '../hooks/useIsMobile';
import { getRecommendedPrice } from '../data/buildingEconomy';
import { SELL_REFUND_RATIO } from '../data/simulation';

interface BuildingPanelProps {
  building: SelectedBuildingInfo;
  onClose: () => void;
  onDelete: (position: GridPosition) => void;
  onMove: (info: SelectedBuildingInfo) => void;
  onPriceChange: (position: GridPosition, newPrice: number) => void;
}

const MIN_PRICE = 1;
const MAX_PRICE = 999;

function getPriceStatus(currentPrice: number | null, recommendedPrice: number | null): { label: string; tone: 'good' | 'warn' | 'neutral' } {
  if (currentPrice === null || recommendedPrice === null) return { label: 'Ambience support', tone: 'neutral' };
  if (currentPrice <= 0) return { label: 'Free entry', tone: 'warn' };
  if (currentPrice > recommendedPrice * 1.35) return { label: 'Price may slow demand', tone: 'warn' };
  if (currentPrice < recommendedPrice * 0.7) return { label: 'Room to raise price', tone: 'good' };
  return { label: 'Fair price', tone: 'good' };
}

function formatMoney(value: number): string {
  return `$${Math.round(value).toLocaleString()}`;
}

const RIDE_PHASE_LABEL: Record<RidePhase, string> = {
  idle: 'Waiting for guests',
  boarding: 'Boarding',
  running: 'Running',
  broken: 'Broken down - repairing',
};

export function BuildingPanel({ building, onClose, onDelete, onMove, onPriceChange }: BuildingPanelProps) {
  const [localPrice, setLocalPrice] = useState(building.currentPrice ?? MIN_PRICE);
  const [confirmSell, setConfirmSell] = useState(false);
  const isMobile = useIsMobile();

  useEffect(() => {
    setLocalPrice(building.currentPrice ?? MIN_PRICE);
    setConfirmSell(false);
  }, [building.id, building.currentPrice]);

  const commitPrice = () => {
    if (building.currentPrice === null) return;
    const clamped = Math.max(MIN_PRICE, Math.min(MAX_PRICE, Math.round(localPrice)));
    setLocalPrice(clamped);
    if (clamped !== building.currentPrice) onPriceChange(building.position, clamped);
  };

  const refundAmount = Math.floor(building.buildCost * SELL_REFUND_RATIO);
  const recommendedPrice = building.currentPrice === null ? null : getRecommendedPrice(building.valueScore, building.quality);
  const previewPrice = building.currentPrice === null ? null : Math.max(MIN_PRICE, Math.min(MAX_PRICE, Math.round(localPrice || 0)));
  const priceStatus = getPriceStatus(previewPrice, recommendedPrice);
  const priceLabel = building.buildingType === BuildingType.RIDE ? 'Admission Price' : 'Service Price';

  const panelStyle = isMobile
    ? {
        position: 'fixed' as const,
        left: 0,
        right: 0,
        bottom: 'calc(56px + var(--safe-bottom))',
        zIndex: 86,
        maxHeight: 'calc(72dvh - var(--safe-bottom))',
      }
    : { position: 'fixed' as const, bottom: 16, left: 16, zIndex: 60 };

  return (
    <motion.div
      style={panelStyle}
      initial={{ y: isMobile ? '100%' : 50, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: isMobile ? '100%' : 20, opacity: 0, transition: { duration: isMobile ? 0.24 : 0.15, ease: 'easeInOut' } }}
      transition={{ type: "spring", stiffness: 350, damping: 25 }}
      drag={isMobile ? 'y' : false}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0, bottom: 0.78 }}
      onDragEnd={(_event, info) => {
        if (!isMobile) return;
        if (info.offset.y > 90 || info.velocity.y > 480) onClose();
      }}
    >
      <div
        className={`px-panel px-panel--manage px-building-panel${isMobile ? ' px-building-panel--mobile' : ' px-anim-enter-up'}`}
        style={{
          padding: 0,
          width: isMobile ? '100%' : 430,
          maxHeight: isMobile ? 'inherit' : undefined,
          overflow: 'hidden',
        }}
      >
        <div className="px-titlebar px-titlebar--manage px-building-panel__top">
          <span className="px-titlebar__label px-building-title-label">
            <span className="px-building-panel__mark">
              <Settings2 className="px-icon-sm" />
            </span>
            <span className="px-building-panel__name">{building.name.toUpperCase()}</span>
            <span className="px-building-type-tag px-building-type-tag--title">{building.buildingType}</span>
          </span>
          <button className="px-btn px-btn--sm" aria-label="Close panel" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div
          className="px-building-panel__body"
          style={{
            maxHeight: isMobile ? 'calc(72dvh - 116px - var(--safe-bottom))' : undefined,
          }}
        >
          {building.statBars && building.statBars.length > 0 && (
            <StatBars bars={building.statBars} />
          )}

          <div className="px-building-metrics" aria-label="Building quick stats">
            <Metric
              label="Upkeep"
              value={building.maintenancePerMinute > 0 ? `${formatMoney(building.maintenancePerMinute)} / min` : '$0 / min'}
              tone={building.maintenancePerMinute > 0 ? 'warn' : 'good'}
            />
            {building.ridePhase != null && building.capacity != null && (
              <>
                <Metric
                  label="Status"
                  value={RIDE_PHASE_LABEL[building.ridePhase]}
                  tone={building.ridePhase === 'broken' ? 'warn' : building.ridePhase === 'running' ? 'good' : 'neutral'}
                />
                <Metric
                  label="Riders"
                  value={`${building.activeRiders ?? 0} / ${building.capacity} every ${building.rideDuration ?? 0}s`}
                  tone="neutral"
                />
                <Metric
                  label="Queue"
                  value={`${building.queueLength ?? 0} waiting`}
                  tone={(building.queueLength ?? 0) > building.capacity * 2 ? 'warn' : 'neutral'}
                />
              </>
            )}
          </div>

          {building.currentPrice !== null ? (
            <div className="px-building-price" style={{ marginBottom: isMobile ? 12 : 16 }}>
              <div className="px-building-price__head">
                <label
                  htmlFor="building-price"
                  className="px-label"
                  style={{ fontSize: isMobile ? 9 : undefined }}
                >
                  {priceLabel}
                </label>
                <div className={`px-building-status px-building-status--${priceStatus.tone}`}>
                  {priceStatus.label}
                </div>
              </div>
              <div className="px-building-price__control">
                <span style={{ fontFamily: "'Press Start 2P', monospace", fontSize: isMobile ? 12 : 14, color: 'var(--px-gold)' }}>$</span>
                <input
                  id="building-price"
                  className="px-input"
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min={MIN_PRICE}
                  max={MAX_PRICE}
                  value={localPrice}
                  onChange={e => setLocalPrice(Number(e.target.value))}
                  onBlur={commitPrice}
                  onKeyDown={e => e.key === 'Enter' && commitPrice()}
                />
              </div>
              {recommendedPrice !== null && (
                <div className="px-building-hint">
                  Recommended around {formatMoney(recommendedPrice)} for this value/quality.
                </div>
              )}
            </div>
          ) : (
            <div className="px-building-hint-card" style={{ marginBottom: isMobile ? 12 : 16 }}>
              Decorations do not charge guests. Use them near paths and busy areas to improve park appeal.
            </div>
          )}

          {confirmSell ? (
            <div className="px-building-confirm">
              <div className="px-label" style={{ fontSize: isMobile ? 8 : 9, marginBottom: 10, color: 'var(--px-red)' }}>
                Sell for ${refundAmount}? (50% refund)
              </div>
              <div className="px-building-actions">
                <button
                  className="px-btn px-btn--danger px-btn--sm"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => onDelete(building.position)}
                >
                  <Trash2 size={13} /> YES, SELL
                </button>
                <button
                  className="px-btn px-btn--sm"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => setConfirmSell(false)}
                >
                  <X size={13} /> CANCEL
                </button>
              </div>
            </div>
          ) : (
            <div className="px-building-actions">
              <button
                className="px-btn px-btn--sm"
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => onMove(building)}
              >
                <ArrowRightLeft size={13} /> Move
              </button>
              <button
                className="px-btn px-btn--danger px-btn--sm"
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => setConfirmSell(true)}
              >
                <Trash2 size={13} /> Sell +${refundAmount}
              </button>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'good' | 'warn' | 'neutral';
}) {
  return (
    <div className={`px-building-metric px-building-metric--${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

const STAT_BAR_COLOR: Record<string, string> = {
  FUN:     'rgba(167,139,250,0.85)',
  HUNGER:  'rgba(251,191,36,0.85)',
  THIRST:  'rgba(56,189,248,0.85)',
  HYGIENE: 'rgba(74,222,128,0.85)',
  APPEAL:  'rgba(251,146,60,0.85)',
};

function StatBars({ bars }: { bars: Array<{ label: string; filled: number }> }) {
  return (
    <div className="px-building-statbars">
      {bars.map(bar => {
        const color = STAT_BAR_COLOR[bar.label] ?? 'rgba(148,163,184,0.7)';
        return (
          <div key={bar.label} className="px-building-statbar">
            <span className="px-building-statbar__label">{bar.label}</span>
            <div className="px-building-statbar__dots">
              {Array.from({ length: 10 }).map((_, i) => (
                <span
                  key={i}
                  className="px-building-statbar__dot"
                  style={{
                    background: i < bar.filled ? color : 'rgba(148,163,184,0.12)',
                  }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
