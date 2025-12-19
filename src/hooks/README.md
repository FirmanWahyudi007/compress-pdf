# useHybridPdfCompressor Hook

A self-contained React hook for compressing PDF files using hybrid image-only mode. This preserves text selectability and vector graphics while compressing embedded images.

## Features

- ✅ **Pre-configured presets** (Low, Balanced, High, Maximum)
- ✅ **Progress tracking** with stages
- ✅ **Automatic download** option
- ✅ **Error handling** built-in
- ✅ **TypeScript support** with full types
- ✅ **Non-React support** via `compressPdfWithPreset()`

## Installation

The hook is already included in your project. Just import it:

```tsx
import { useHybridPdfCompressor } from '@/hooks';
// or
import { useHybridPdfCompressor } from '@/hooks/useHybridPdfCompressor';
```

## Quick Start

### React Component

```tsx
import { useHybridPdfCompressor, formatBytes } from '@/hooks';

function MyCompressor() {
  const { 
    compress, 
    download, 
    isCompressing, 
    progress, 
    result, 
    error 
  } = useHybridPdfCompressor();

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await compress(file, 'balanced'); // Use balanced preset
    }
  };

  return (
    <div>
      <input type="file" accept=".pdf" onChange={handleFile} />
      
      {isCompressing && (
        <p>{progress.message} - {progress.percentage}%</p>
      )}
      
      {result && (
        <div>
          <p>Reduced by {result.reduction}%</p>
          <p>{formatBytes(result.originalSize)} → {formatBytes(result.finalSize)}</p>
          <button onClick={download}>Download</button>
        </div>
      )}
      
      {error && <p>Error: {error.message}</p>}
    </div>
  );
}
```

### Non-React / Standalone

```typescript
import { compressPdfWithPreset } from '@/hooks';

async function compressFile(file: File) {
  const result = await compressPdfWithPreset(file, 'high', {
    onProgress: (stage, pct, msg) => {
      console.log(`${stage}: ${pct}% - ${msg}`);
    }
  });
  
  console.log(`Reduced by ${result.reduction}%`);
  return result.bytes; // Uint8Array
}
```

## Presets

| Preset | JPEG Quality | Max Dimensions | Description |
|--------|--------------|----------------|-------------|
| `low` | 90 | 2560×2560 | Minimal compression, best quality |
| `balanced` | 75 | 1920×1920 | Good compression with acceptable quality |
| `high` | 60 | 1440×1440 | Strong compression, reduced quality |
| `maximum` | 45 | 1280×1280 | Aggressive compression, lower quality |

## API Reference

### `useHybridPdfCompressor(options?)`

#### Options

```typescript
interface UseHybridPdfCompressorOptions {
  autoDownload?: boolean;      // Auto-download after compression (default: false)
  filenameSuffix?: string;     // Output filename suffix (default: '_compressed')
  onStart?: (file: File) => void;
  onProgress?: (progress: CompressionProgress) => void;
  onComplete?: (result: CompressionResultWithMeta) => void;
  onError?: (error: Error) => void;
}
```

#### Return Value

```typescript
interface UseHybridPdfCompressorReturn {
  compress: (file: File, preset?: CompressionPreset, customSettings?) => Promise<Result | null>;
  download: () => void;           // Download the result
  reset: () => void;              // Reset state
  isCompressing: boolean;         // Loading state
  progress: CompressionProgress;  // Current progress
  result: Result | null;          // Compression result
  error: Error | null;            // Last error
  presets: typeof COMPRESSION_PRESETS;
  getPresetSettings: (preset) => HybridCompressionSettings;
}
```

### Progress Stages

| Stage | Description |
|-------|-------------|
| `idle` | Ready to compress |
| `reading` | Reading PDF file |
| `extract` | Extracting images from PDF |
| `compress` | Compressing images with mozjpeg |
| `replace` | Replacing images in PDF |
| `qpdf` | Running QPDF structural optimization |
| `done` | Compression complete |
| `error` | An error occurred |

### Result Object

```typescript
interface CompressionResultWithMeta {
  bytes: Uint8Array;          // Compressed PDF
  originalSize: number;       // Original size in bytes
  finalSize: number;          // Final size in bytes
  reduction: number;          // Reduction percentage (0-100)
  originalName: string;       // Original filename
  outputName: string;         // Suggested output filename
  durationMs: number;         // Compression duration
  blobUrl: string;            // Blob URL for preview/download
  preset: CompressionPreset;  // Preset used
  stats: {
    totalImages: number;
    imagesCompressed: number;
    imagesFailed: number;
    originalImageSize: number;
    compressedImageSize: number;
  };
  warnings: string[];
}
```

## Custom Settings

Override preset settings with custom values:

```tsx
const { compress } = useHybridPdfCompressor();

await compress(file, 'balanced', {
  jpegQuality: 80,      // Override quality
  maxWidth: 1600,       // Override max width
  runQpdfOptimization: false  // Skip QPDF step
});
```

## Example Component

See `src/components/SimplePdfCompressor.tsx` for a complete example with:
- Preset selection UI
- Drag & drop file input
- Progress bar
- Result display with stats
- Download button

## Dependencies

The hook uses these internal utilities:
- `hybridImageOnly.ts` - Core compression logic
- `pdfImageExtractor.ts` - PDF.js image extraction
- `qpdfOptimize.ts` - QPDF WASM optimization

External dependencies:
- `pdfjs-dist` - PDF parsing
- `pdf-lib` - PDF manipulation
- `@jsquash/jpeg` - mozjpeg WASM encoder
- `@neslinesli93/qpdf-wasm` - QPDF WASM

## Tips

1. **Large PDFs (1000+ pages)**: The extractor has built-in timeout handling and will skip problematic pages/images automatically.

2. **Memory**: For very large PDFs, consider processing in a Web Worker.

3. **Blob URLs**: If `autoDownload` is false, remember to call `reset()` eventually to revoke the blob URL.

4. **Quality vs Size**: Start with `balanced` preset. Use `high` or `maximum` only if file size is critical and quality loss is acceptable.
