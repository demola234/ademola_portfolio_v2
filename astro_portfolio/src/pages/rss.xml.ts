import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';

const md = new MarkdownIt({ html: true, linkify: true });

// Feed readers show the article outside the site, so root-relative links and
// images ("/writing/...") have to point back at the site.
function absolutize(html: string, site: URL) {
  return html.replace(/(src|href)="\/(?!\/)([^"]*)"/g, (_, attr, path) => `${attr}="${new URL(path, site)}"`);
}

export async function GET(context: APIContext) {
  const site = context.site!;
  const posts = (await getCollection('writing')).sort(
    (a, b) => b.data.date.valueOf() - a.data.date.valueOf(),
  );

  return rss({
    title: 'Ademola Kolawole — Writing',
    description: 'Deep-dives on systems, mobile internals, Go, Rust and software craft, plus personal essays.',
    site,
    trailingSlash: false,
    items: posts.map((post) => ({
      title: post.data.title,
      description: post.data.excerpt,
      pubDate: post.data.date,
      link: `/writing/${post.slug}`,
      categories: post.data.tags,
      content: absolutize(
        sanitizeHtml(md.render(post.body), {
          allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img']),
        }),
        site,
      ),
    })),
    customData: '<language>en</language>',
  });
}
