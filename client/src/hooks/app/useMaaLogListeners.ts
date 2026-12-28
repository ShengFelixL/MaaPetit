import { useEffect } from 'react';
import { useMaaCallbackLogger, useMaaAgentLogger } from '@/utils/useMaaCallbackLogger';
import { useStarOrderReminder } from '@/utils/useStarOrderReminder';
import { startGlobalCallbackListener } from '@/components/connection/callbackCache';

export function useMaaLogListeners() {
  // 启用 MAA 回调日志监听
  useMaaCallbackLogger();
  useStarOrderReminder();
  useMaaAgentLogger();

  useEffect(() => {
    void startGlobalCallbackListener().catch(() => {});
  }, []);
}
