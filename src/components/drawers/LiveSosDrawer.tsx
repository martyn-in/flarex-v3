'use client';

import React from 'react';
import FlareXFeatureDrawer from '@/components/FlareXFeatureDrawer';
import LiveSosPanel from '@/components/panels/LiveSosPanel';
import { useIntelligence } from '@/context/IntelligenceContext';

export interface LiveSosDrawerProps {
  open?: boolean;
  onClose?: () => void;
}

export default function LiveSosDrawer({ open, onClose }: LiveSosDrawerProps) {
  const context = useIntelligence();
  const isOpen = open !== undefined ? open : context.activeDrawer === 'live_sos';
  const handleClose = onClose || context.closeDrawer;

  return (
    <FlareXFeatureDrawer
      open={isOpen}
      feature="sos"
      title="LIVE SOS COMMAND"
      subtitle="Real-time mobile HTTP SOS intake & emergency dispatch"
      onClose={handleClose}
    >
      <LiveSosPanel />
    </FlareXFeatureDrawer>
  );
}

export { LiveSosDrawer };
