import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'ReadSync',
    description:
      'Track and sync novels, manga, manhwa, and webtoons in a single reading dashboard.',
    permissions: ['storage'],
    host_permissions: [
      'https://graphql.anilist.co/*',
      'https://api.mangadex.org/*',
      'https://uploads.mangadex.org/*',
    ],
  },
});
