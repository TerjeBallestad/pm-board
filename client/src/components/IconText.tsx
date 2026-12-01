// A short mark with its 14px Lucide icon before it, 6px apart (DD-042): blocked (Ban), a claim
// (Flag), resolved (Check). The icon takes the text's colour, so the mark keeps the colour it had
// as a glyph: orange for blocked, gold for a claim, grey for the rest.
import type { ReactNode } from 'react';
import { Icon, type IconComponent } from '@terjeballestad/bob';
import { cx } from '../classes';

export function IconText({ icon, label, className, children }: { icon: IconComponent; label?: string; className?: string; children?: ReactNode }) {
  return (
    <span className={cx('pm-icon-text inline-flex items-center gap-1.5', className)}>
      <Icon icon={icon} label={label} />
      {children}
    </span>
  );
}
