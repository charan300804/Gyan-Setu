declare module 'react-qr-scanner' {
  import type { ComponentType, CSSProperties } from 'react';

  export interface QrScannerProps {
    onScan: (data: { text?: string } | null) => void;
    onError: (err: unknown) => void;
    delay?: number | false;
    style?: CSSProperties;
    className?: string;
    constraints?: MediaStreamConstraints;
  }

  const QrScanner: ComponentType<QrScannerProps>;
  export default QrScanner;
}
