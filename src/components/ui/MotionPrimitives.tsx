import type { ReactNode } from 'react';
import { motion } from 'motion/react';

export const RF_EASE = [0.22, 1, 0.36, 1] as const;
export const RF_SNAP = [0.45, 0, 0.15, 1] as const;

interface PageTransitionProps {
  sectionKey: string;
  children: ReactNode;
}

export function PageTransition({ sectionKey, children }: PageTransitionProps) {
  return (
    <motion.div
      key={sectionKey}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.24, ease: RF_EASE }}
      className="min-w-0"
    >
      {children}
    </motion.div>
  );
}

interface StaggerContainerProps {
  children: ReactNode;
  className?: string;
  staggerDelay?: number;
}

export function StaggerContainer({
  children,
  className = '',
  staggerDelay = 0.045,
}: StaggerContainerProps) {
  return (
    <motion.div
      initial="hidden"
      animate="visible"
      variants={{
        hidden: {},
        visible: {
          transition: {
            staggerChildren: staggerDelay,
            delayChildren: 0.02,
          },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface StaggerItemProps {
  children: ReactNode;
  className?: string;
}

export function StaggerItem({ children, className = '' }: StaggerItemProps) {
  return (
    <motion.div
      variants={{
        hidden: { opacity: 0, y: 10 },
        visible: {
          opacity: 1,
          y: 0,
          transition: { duration: 0.28, ease: RF_EASE },
        },
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface PanelRevealProps {
  children: ReactNode;
  className?: string;
  delay?: number;
}

export function PanelReveal({ children, className = '', delay = 0 }: PanelRevealProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay, ease: RF_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
