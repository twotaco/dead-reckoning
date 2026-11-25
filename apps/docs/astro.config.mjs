// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
	server: { host: '0.0.0.0' },
	vite: { server: { allowedHosts: ['kiro-crew.tailcf095e.ts.net'] } },
	integrations: [
		starlight({
			title: 'Animates Docs',
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/twotaco/dead-reckoning' }],
			customCss: ['./src/styles/custom.css'],
			head: [
				{ tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.googleapis.com' } },
				{ tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' } },
				{ tag: 'link', attrs: {
					rel: 'stylesheet',
					href: 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT@9..144,500..700,100&family=Figtree:wght@400;500;600;700&display=swap'
				}},
			],
			sidebar: [
				{ label: 'What is Animates', slug: 'index' },
				{ label: 'Create a World', slug: 'create-a-world' },
				{ label: 'Add a device', slug: 'add-a-device' },
				{ label: 'Give it a Mate', slug: 'give-it-a-mate' },
				{ label: 'The Channel and episodes', slug: 'channel-and-episodes' },
				{ label: 'Set up with Kiro', slug: 'set-up-with-kiro' },
			],
		}),
	],
});
