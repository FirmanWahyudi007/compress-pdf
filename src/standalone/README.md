# Standalone PDF Image Compressor

Self-contained PDF image compression module. Copy this folder to any React project for instant PDF compression with presets.

## Features

- ✅ **Preset-based compression** - low, balanced, high, maximum
- ✅ **Preserves text & vectors** - only compresses embedded images
- ✅ **High-quality JPEG** - uses mozjpeg for optimal compression
- ✅ **React hook included** - easy state management
- ✅ **No QPDF dependency** - purely browser-based
- ✅ **TypeScript support** - full type definitions

## Quick Start

### 1. Install Dependencies

```bash
npm install pdfjs-dist pdf-lib @jsquash/jpeg
```

### 2. Copy Standard Fonts

Copy `pdfjs-dist/standard_fonts/` to your `public/standard_fonts/` folder:

```bash
# From your project root
cp -r node_modules/pdfjs-dist/standard_fonts public/
```

### 3. Copy This Folder

Copy the entire `standalone/` folder to your project's `src/` directory.

### 4. Use It!

```tsx
import { useStandalonePdfCompressor } from './standalone';

function PdfCompressor() {
  const { compress, isCompressing, progress, result, download, error } = useStandalonePdfCompressor();

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    await compress(file, 'balanced');
  };

  return (
    <div>
      <input type="file" accept=".pdf" onChange={handleFile} disabled={isCompressing} />
      
      {isCompressing && (
        <p>⏳ {progress.message} ({progress.percent.toFixed(0)}%)</p>
      )}
      
      {result && (
        <div>
          <p>✅ Compressed! Reduced by {result.reduction}%</p>
          <button onClick={() => download()}>Download</button>
        </div>
      )}
      
      {error && <p>❌ Error: {error}</p>}
    </div>
  );
}
```

## Presets

| Preset | JPEG Quality | Max Size | Best For |
|--------|-------------|----------|----------|
| `low` | 90% | 2560px | Minimal compression, highest quality |
| `balanced` | 75% | 1920px | Good balance of quality and size |
| `high` | 60% | 1440px | Smaller files, good quality |
| `maximum` | 45% | 1280px | Smallest files, noticeable quality loss |

## API Reference

### `useStandalonePdfCompressor()`

React hook for PDF compression.

```tsx
const {
  compress,      // (file, preset?) => Promise<CompressionResult | null>
  compressCustom,// (file, settings) => Promise<CompressionResult | null>
  isCompressing, // boolean
  progress,      // { stage, percent, message }
  result,        // CompressionResult | null
  error,         // string | null
  reset,         // () => void
  download,      // (filename?) => void
  presets,       // Available presets
  getPresetInfo, // (preset) => string
} = useStandalonePdfCompressor();
```

### `compressPdfWithPreset(file, preset, onProgress?)`

Direct function for compression without React.

```tsx
import { compressPdfWithPreset } from './standalone';

const result = await compressPdfWithPreset(file, 'balanced', (stage, percent, message) => {
  console.log(`${stage}: ${percent}% - ${message}`);
});
```

### `compressPdf(file, settings, onProgress?)`

Custom settings compression.

```tsx
import { compressPdf } from './standalone';

const result = await compressPdf(file, {
  jpegQuality: 70,
  maxWidth: 1600,
  maxHeight: 1600,
  minImageSize: 100,
});
```

### `CompressionResult`

```tsx
interface CompressionResult {
  bytes: Uint8Array;      // Compressed PDF bytes
  blob: Blob;             // Ready for download
  originalSize: number;   // Original size in bytes
  finalSize: number;      // Compressed size in bytes
  reduction: number;      // Reduction percentage
  stats: {
    totalImages: number;
    imagesCompressed: number;
    imagesSkipped: number;
    imagesFailed: number;
    originalImageSize: number;
    compressedImageSize: number;
  };
  warnings: string[];     // Any warnings during compression
}
```

## Utility Functions

```tsx
import { formatBytes, downloadBlob } from './standalone';

formatBytes(1234567);  // "1.18 MB"
downloadBlob(blob, 'compressed.pdf');
```

## Files Structure

```
standalone/
├── index.ts         # Main exports
├── compressor.ts    # Core compression logic
├── useCompressor.ts # React hook
├── utils.ts         # Utility functions
└── README.md        # This file
```

## Browser Compatibility

- Modern browsers with WebAssembly support
- Chrome 57+, Firefox 52+, Safari 11+, Edge 79+

## How It Works

1. **Extract Images** - Uses pdf.js to find all embedded image XObjects
2. **Downscale** - Reduces large images to max dimensions if needed
3. **Encode JPEG** - Uses mozjpeg WASM for high-quality JPEG compression
4. **Replace** - Uses pdf-lib to replace images in the PDF

Text and vector graphics are preserved - only raster images are compressed.

## Troubleshooting

### "Ensure standardFontDataUrl is set"
Copy the standard fonts folder to your public directory:
```bash
cp -r node_modules/pdfjs-dist/standard_fonts public/
```

### Large PDFs are slow
This is normal for PDFs with many pages. The hook provides progress updates for user feedback.

### Some images not compressed
Images smaller than `minImageSize` are skipped. Some image types (masks, indexed color) may not compress well.

## License

MIT - Use freely in any project.
