import React, { useState, useEffect, useRef } from "react";
import { ImageOff } from "lucide-react";
import { fetchMediaBlob } from "../api";
import { getSignedMediaUrl } from "../signed-url-cache";
import { cn } from "../ui";

export interface AuthImageProps
  extends React.ImgHTMLAttributes<HTMLImageElement> {
  storagePath?: string;
  src?: string;
  alt?: string;
  fallbackText?: string;
  priority?: boolean;
}

function normalizeMediaPath(targetPath: string): string {
  if (targetPath.includes("/api/v1/media/file?path=")) {
    const parts = targetPath.split("/api/v1/media/file?path=");
    try {
      return decodeURIComponent(parts[1] || "");
    } catch {
      return parts[1] || "";
    }
  }
  return targetPath;
}

export function AuthImage({
  storagePath,
  src,
  alt = "Imagem",
  className,
  style,
  fallbackText,
  priority = false,
  onLoad,
  onError,
  ...rest
}: AuthImageProps): React.JSX.Element {
  const targetPath = storagePath || src || "";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [shouldLoad, setShouldLoad] = useState<boolean>(priority);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const [sourceMode, setSourceMode] = useState<"direct" | "signed" | "blob">(
    "signed"
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<boolean>(false);
  const [loaded, setLoaded] = useState<boolean>(false);

  // Lazy loading via IntersectionObserver when not priority.
  useEffect(() => {
    if (priority) {
      setShouldLoad(true);
      return;
    }
    if (shouldLoad) {
      return;
    }
    if (!targetPath || typeof IntersectionObserver === "undefined") {
      setShouldLoad(true);
      return;
    }
    const element = containerRef.current;
    if (!element) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [priority, shouldLoad, targetPath]);

  // Resolve the image source: signed Silo URL first, proxy blob fallback.
  useEffect(() => {
    if (!shouldLoad) {
      return;
    }

    const requestId = ++requestIdRef.current;
    let active = true;

    const cleanupBlob = () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };

    setResolvedSrc(null);
    setLoaded(false);
    setError(false);
    setLoading(true);

    if (!targetPath) {
      setLoading(false);
      setError(true);
      return;
    }

    if (targetPath.startsWith("data:") || targetPath.startsWith("blob:")) {
      setSourceMode("direct");
      setResolvedSrc(targetPath);
      setLoading(false);
      return () => {
        active = false;
      };
    }

    const cleanPath = normalizeMediaPath(targetPath);

    const loadFallback = async () => {
      try {
        const blobUrl = await fetchMediaBlob(cleanPath);
        if (!active || requestIdRef.current !== requestId) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        cleanupBlob();
        blobUrlRef.current = blobUrl;
        setSourceMode("blob");
        setResolvedSrc(blobUrl);
        setLoading(false);
      } catch {
        if (active && requestIdRef.current === requestId) {
          setError(true);
          setLoading(false);
        }
      }
    };

    void (async () => {
      try {
        const signedUrl = await getSignedMediaUrl(cleanPath);
        if (!active || requestIdRef.current !== requestId) {
          return;
        }
        if (!signedUrl) {
          throw new Error("Missing signed URL");
        }
        setSourceMode("signed");
        setResolvedSrc(signedUrl);
        setLoading(false);
      } catch {
        if (!active || requestIdRef.current !== requestId) {
          return;
        }
        await loadFallback();
      }
    })();

    return () => {
      active = false;
      cleanupBlob();
    };
  }, [shouldLoad, targetPath]);

  const handleImageError = (
    event: React.SyntheticEvent<HTMLImageElement, Event>
  ) => {
    if (sourceMode === "signed") {
      const requestId = requestIdRef.current;
      const cleanPath = normalizeMediaPath(targetPath);
      setLoading(true);
      setError(false);
      setResolvedSrc(null);

      fetchMediaBlob(cleanPath)
        .then((blobUrl) => {
          if (!mountedRef.current || requestIdRef.current !== requestId) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          if (blobUrlRef.current) {
            URL.revokeObjectURL(blobUrlRef.current);
          }
          blobUrlRef.current = blobUrl;
          setSourceMode("blob");
          setResolvedSrc(blobUrl);
          setLoading(false);
        })
        .catch(() => {
          if (!mountedRef.current || requestIdRef.current !== requestId) {
            return;
          }
          onError?.(event);
          setError(true);
          setLoading(false);
        });
      return;
    }

    onError?.(event);
    setError(true);
    setLoading(false);
  };

  if (!shouldLoad) {
    return (
      <div
        ref={containerRef}
        aria-hidden="true"
        className={cn("animate-pulse bg-slate-200/70", className)}
        style={style}
      />
    );
  }

  if (error) {
    return (
      <div
        className={cn(
          "flex h-full w-full flex-col items-center justify-center gap-1.5 bg-slate-100 px-3 py-4 text-center text-xs text-slate-400",
          className
        )}
        style={style}
      >
        <ImageOff className="h-5 w-5" />
        <span>{fallbackText || "Erro ao carregar"}</span>
      </div>
    );
  }

  if (loading || !resolvedSrc) {
    return (
      <div
        ref={containerRef}
        aria-hidden="true"
        className={cn("animate-pulse bg-slate-200/70", className)}
        style={style}
      />
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={cn(
        "block transition-opacity duration-300",
        loaded ? "opacity-100" : "opacity-0",
        className
      )}
      style={style}
      onLoad={(event) => {
        setLoaded(true);
        onLoad?.(event);
      }}
      onError={handleImageError}
      {...rest}
    />
  );
}
