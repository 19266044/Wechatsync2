import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    include: ['__tests__/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // 与 vite.config.ts 保持一致：直接解析到 core 源码，
      // 否则 import.meta.glob 会走包 exports，找不到 private/ 目录
      '@wechatsync/core': path.resolve(__dirname, '../core/src'),
    },
  },
})
