import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import {viteStaticCopy} from 'vite-plugin-static-copy'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Ship pdf.js glyph resources so CJK maps and non-embedded (standard) fonts
    // render correctly inside the built viewer. They are served from the app
    // root under pdfjs/.
    viteStaticCopy({
      targets: [
        {src: 'node_modules/pdfjs-dist/cmaps/**/*', dest: 'pdfjs/cmaps'},
        {src: 'node_modules/pdfjs-dist/standard_fonts/**/*', dest: 'pdfjs/standard_fonts'},
      ],
    }),
  ],
})
