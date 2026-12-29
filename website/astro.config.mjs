import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const group = (label, items) => ({ label, items });

export default defineConfig({
  site: 'https://docs.bitpify.com',
  integrations: [
    starlight({
      title: 'Bitpify Docs',
      description: 'Help center and developer documentation for Bitpify, the Bitcoin-only shop.',
      logo: {
        light: './src/assets/bitpify-receipt-logo-light.svg',
        dark: './src/assets/bitpify-receipt-logo-dark.svg',
        alt: 'Bitpify Docs',
        replacesTitle: true,
      },
      favicon: '/favicon.svg',
      components: { Hero: './src/components/Hero.astro' },
      head: [
        { tag: 'script', attrs: { src: '/walkthrough.js', defer: true } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#FBF5E9', media: '(prefers-color-scheme: light)' } },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#111111', media: '(prefers-color-scheme: dark)' } },
      ],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/Bitpify/Bitpify' }],
      editLink: { baseUrl: 'https://github.com/Bitpify/Bitpify/edit/main/website/' },
      customCss: ['./src/styles/custom.css'],
      sidebar: [
        group('Get started', ['start/what-is-bitpify', 'start/try-locally', 'start/deploy-button', 'start/self-host', 'start/first-steps', 'start/move-from-another-shop', 'start/upgrade']),
        group('Products and selling', ['sell/products', 'sell/inventory', 'sell/locations', 'sell/purchasing', 'sell/bundles-and-price-breaks', 'sell/digital-and-subscriptions', 'sell/discounts-and-gift-cards', 'sell/business-customers', 'sell/markets', 'sell/point-of-sale']),
        group('Payments, orders and shipping', ['orders/payments', 'orders/orders', 'orders/shipping', 'orders/local-delivery', 'orders/labels-and-live-prices', 'orders/taxes', 'orders/import-duties', 'orders/returns-and-refunds', 'orders/customers']),
        group('Online store and marketing', ['store/themes', 'store/pages-and-content', 'store/content-types', 'store/languages', 'store/marketing', 'store/reports', 'store/search-engines-and-speed']),
        group('Run your shop safely', ['admin/staff-and-sign-in', 'admin/settings', 'admin/checkout-questions', 'admin/rules', 'admin/apps', 'admin/privacy-and-data']),
        group('Developers', ['developers/overview', 'developers/admin-api', 'developers/webhooks', 'developers/apps', 'developers/directory', 'developers/storefront-api', 'developers/ai-agents', 'developers/product-feed', 'developers/configuration', 'developers/architecture']),
      ],
    }),
  ],
});
