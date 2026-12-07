import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, RefreshCw, X } from 'lucide-react';

export interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptured: (dataUrl: string, naturalWidth: number, naturalHeight: number) => void;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onCaptured,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const stopActiveStream = useCallback(() => {
    const active = streamRef.current;
    if (active) {
      for (const track of active.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {}
    }
    setIsReady(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      stopActiveStream();
      setErrorMsg(null);
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      setIsReady(false);
      stopActiveStream();

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (!cancelled) {
          setErrorMsg('Este dispositivo o entorno no permite acceso directo a la cámara.');
          setIsLoading(false);
        }
        return;
      }

      const primaryConstraints: MediaStreamConstraints = {
        video: selectedDeviceId
          ? {
              deviceId: { exact: selectedDeviceId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
        audio: false,
      };

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (err: any) {
          if (!cancelled) {
            const name = String(err?.name || '');
            if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
              setErrorMsg('Permiso de cámara denegado. Habilita el acceso e inténtalo de nuevo.');
            } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
              setErrorMsg('No se detectó ninguna cámara disponible en este equipo.');
            } else {
              setErrorMsg('No se pudo iniciar la cámara. Verifica que no esté en uso por otra app.');
            }
            setIsLoading(false);
          }
          return;
        }
      }

      if (cancelled) {
        for (const t of stream.getTracks()) {
          try {
            t.stop();
          } catch {}
        }
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {}
      }

      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) {
          const videoDevices = list.filter((d) => d.kind === 'videoinput');
          setDevices(videoDevices);
          if (!selectedDeviceId && videoDevices.length > 0) {
            const activeTrack = stream.getVideoTracks()[0];
            const activeId = activeTrack?.getSettings?.().deviceId;
            if (activeId) {
              setSelectedDeviceId(activeId);
            }
          }
        }
      } catch {}

      if (!cancelled) {
        setIsLoading(false);
        setIsReady(true);
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopActiveStream();
    };
  }, [isOpen, selectedDeviceId, stopActiveStream]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        stopActiveStream();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [isOpen, onClose, stopActiveStream]);

  if (!isOpen) return null;

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    const maxDim = 2048;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const targetW = Math.max(1, Math.round(vw * scale));
    const targetH = Math.max(1, Math.round(vh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    canvas.width = 0;
    canvas.height = 0;

    stopActiveStream();
    onCaptured(dataUrl, targetW, targetH);
  };

  const handleCycleCamera = () => {
    if (devices.length < 2) return;
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const next = devices[(idx + 1) % devices.length];
    if (next) {
      setSelectedDeviceId(next.deviceId);
    }
  };

  const modal = (
    <div
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          stopActiveStream();
          onClose();
        }
      }}
      className="fixed inset-0 z-[1000] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 select-none"
    >
      <div className="w-full max-w-xl rounded-2xl bg-[var(--gf-surface-elevated)] border border-[var(--gf-border-strong)] shadow-2xl p-4 space-y-3 text-[var(--gf-text)] bn-modal-in">
        <div className="flex items-center justify-between border-b border-[var(--gf-border)] pb-2.5">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[var(--gf-accent)]" />
            <h3 className="text-sm font-semibold">Capturar foto con cámara</h3>
          </div>
          <div className="flex items-center gap-1.5">
            {devices.length > 1 && (
              <button
                type="button"
                onClick={handleCycleCamera}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--gf-surface-subtle)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-xs cursor-pointer"
                title="Cambiar cámara"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Cambiar</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                stopActiveStream();
                onClose();
              }}
              className="p-1 rounded-lg text-[var(--gf-text-muted)] hover:text-[var(--gf-text)] cursor-pointer"
              title="Cerrar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-black/90 border border-[var(--gf-border)] flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-contain"
          />
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/65 text-xs text-white/80">
              Iniciando cámara...
            </div>
          )}
          {errorMsg && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 bg-black/80 text-center">
              <p className="text-xs text-rose-300 max-w-sm leading-relaxed">{errorMsg}</p>
              <button
                type="button"
                onClick={() => setSelectedDeviceId((prev) => prev)}
                className="px-3 py-1.5 rounded-lg bg-[var(--gf-surface-elevated)] border border-[var(--gf-border-strong)] text-xs cursor-pointer"
              >
                Reintentar
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-[11px] text-[var(--gf-text-muted)]">
            Al tomar la foto se abrirá el recorte antes de insertarla.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                stopActiveStream();
                onClose();
              }}
              className="px-3.5 py-1.5 rounded-full bg-[var(--gf-surface-subtle)] hover:bg-[var(--gf-surface-hover)] border border-[var(--gf-border)] text-xs font-medium cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!isReady || Boolean(errorMsg)}
              onClick={handleCapture}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[var(--gf-accent)] hover:bg-[var(--gf-accent-hover)] text-[var(--gf-accent-fg)] text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-md"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Capturar foto</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
};
