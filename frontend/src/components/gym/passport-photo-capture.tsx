import { Camera, RotateCcw, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { API_BASE } from "@/lib/api";

interface PassportPhotoCaptureProps {
  value: string | null;
  photoUrl?: string | null;
  onChange: (photoData: string | null) => void;
}

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function blobAsDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read the captured photo."));
    };
    reader.onerror = () => reject(new Error("Could not read the captured photo."));
    reader.readAsDataURL(blob);
  });
}

async function cropToPassport(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 300;
  canvas.height = 400;
  const targetRatio = canvas.width / canvas.height;
  const sourceRatio = sourceWidth / sourceHeight;
  let cropWidth = sourceWidth;
  let cropHeight = sourceHeight;
  if (sourceRatio > targetRatio) cropWidth = sourceHeight * targetRatio;
  else cropHeight = sourceWidth / targetRatio;
  const offsetX = (sourceWidth - cropWidth) / 2;
  const offsetY = (sourceHeight - cropHeight) / 2;

  const context = canvas.getContext("2d");
  if (!context) throw new Error("Photo cropping is not supported on this device.");
  context.drawImage(
    source,
    offsetX,
    offsetY,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );

  for (const quality of [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.15, 0.05, 0]) {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error("Could not encode the captured photo."));
        },
        "image/jpeg",
        quality,
      );
    });
    if (blob.size <= 40 * 1024) return blobAsDataUrl(blob);
  }
  throw new Error("Photo could not be compressed below 40 KB. Choose a simpler image.");
}

export function PassportPhotoCapture({
  value,
  photoUrl,
  onChange,
}: PassportPhotoCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");

  const stopCamera = useCallback(() => {
    stopTracks(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOpen(false);
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  const openCamera = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access is unavailable. Use Upload Photo instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: "user",
        },
        audio: false,
      });
      streamRef.current = stream;
      if (!videoRef.current) {
        stopTracks(stream);
        streamRef.current = null;
        return;
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setCameraOpen(true);
    } catch (cameraError) {
      stopTracks(streamRef.current);
      streamRef.current = null;
      const name = cameraError instanceof DOMException ? cameraError.name : "";
      setError(
        name === "NotFoundError"
          ? "No camera was found. Use Upload Photo instead."
          : name === "NotAllowedError" || name === "PermissionDeniedError"
            ? "Camera access was blocked. Check Windows camera privacy settings or use Upload Photo."
            : "Could not open the camera. Use Upload Photo instead.",
      );
    }
  };

  const capture = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setError("The camera is not ready yet. Try again in a moment.");
      return;
    }
    setProcessing(true);
    setError("");
    try {
      onChange(await cropToPassport(video, video.videoWidth, video.videoHeight));
      stopCamera();
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : "Could not capture photo.");
    } finally {
      setProcessing(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    if (!file.type.startsWith("image/")) {
      setError("Choose an image file.");
      return;
    }
    setProcessing(true);
    try {
      const image = await createImageBitmap(file);
      try {
        onChange(await cropToPassport(image, image.width, image.height));
      } finally {
        image.close();
      }
    } catch {
      setError("Could not open that image. Choose a JPEG or PNG photo.");
    } finally {
      setProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const existingPhotoUrl = photoUrl
    ? `${API_BASE.replace(/\/api$/, "")}${photoUrl}`
    : null;
  const preview = value ?? existingPhotoUrl;

  return (
    <div className="space-y-2">
      <div className="relative mx-auto aspect-[3/4] w-36 overflow-hidden rounded-lg border bg-muted">
        <video
          ref={videoRef}
          className={cameraOpen ? "size-full object-cover" : "hidden"}
          autoPlay
          muted
          playsInline
          aria-label="Live camera preview"
        />
        {cameraOpen ? (
          <div className="pointer-events-none absolute inset-[6%] rounded-md border-2 border-dashed border-white/90 shadow-[0_0_0_999px_rgba(0,0,0,0.2)]" />
        ) : preview ? (
          <img src={preview} alt="Member passport portrait preview" className="size-full object-cover" />
        ) : (
          <div className="grid size-full place-items-center text-muted-foreground">
            <Camera className="size-8" aria-hidden="true" />
          </div>
        )}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {cameraOpen ? (
          <>
            <Button type="button" size="sm" onClick={capture} disabled={processing}>
              <Camera />
              Capture Photo
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={stopCamera}>
              Cancel Camera
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => void openCamera()} disabled={processing}>
              <Camera />
              {preview ? "Retake" : "Open Camera"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={processing}
            >
              {preview ? <RotateCcw /> : <Upload />}
              {preview ? "Replace Photo" : "Upload Photo"}
            </Button>
          </>
        )}
      </div>
      {value ? (
        <button
          type="button"
          className="mx-auto block text-xs text-muted-foreground underline"
          onClick={() => onChange(null)}
        >
          Remove selected photo
        </button>
      ) : null}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label="Upload a member photo"
        onChange={(event) => void upload(event.currentTarget.files?.[0])}
      />
      {error ? <p role="alert" className="text-center text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
