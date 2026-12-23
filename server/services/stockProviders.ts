/**
 * Independent Stock Photo Provider Handlers (Unsplash, Pexels, Pixabay)
 * Respects provider API requirements and license/attribution metadata.
 * Never fabricates mock results when API keys are unconfigured.
 */

import { safeFetchUrl } from '../security';

export interface StockPhotoResult {
  provider: 'unsplash' | 'pexels' | 'pixabay';
  id: string;
  title: string;
  author: string;
  authorUrl?: string;
  sourceUrl: string;
  downloadUrl: string;
  thumbnailUrl: string;
  width?: number;
  height?: number;
  license: string;
  attributionRequired: boolean;
}

export interface StockProviderStatus {
  provider: 'unsplash' | 'pexels' | 'pixabay';
  configured: boolean;
  licensePolicy: string;
}

export function getStockProviderStatuses(): StockProviderStatus[] {
  return [
    {
      provider: 'unsplash',
      configured: Boolean(process.env.UNSPLASH_ACCESS_KEY),
      licensePolicy: 'Unsplash License (Ücretsiz ticari/kişisel kullanım, fotoğrafçı atfı önerilir)',
    },
    {
      provider: 'pexels',
      configured: Boolean(process.env.PEXELS_API_KEY),
      licensePolicy: 'Pexels License (Ücretsiz kullanım, yeniden satış kısıtlı, atıf önerilir)',
    },
    {
      provider: 'pixabay',
      configured: Boolean(process.env.PIXABAY_API_KEY),
      licensePolicy: 'Pixabay Content License (Ücretsiz kullanım, marka/kişi haklarına dikkat edilmeli)',
    },
  ];
}

export async function searchStockProvider(
  provider: 'unsplash' | 'pexels' | 'pixabay',
  query: string
): Promise<{ configured: boolean; results: StockPhotoResult[]; message?: string }> {
  const q = encodeURIComponent(query.trim());
  if (!q) return { configured: true, results: [] };

  if (provider === 'unsplash') {
    const key = process.env.UNSPLASH_ACCESS_KEY;
    if (!key) {
      return {
        configured: false,
        results: [],
        message: 'UNSPLASH_ACCESS_KEY yapılandırılmamış. .env dosyasına veya sistem ortam değişkenine ekleyin.',
      };
    }
    const res = await safeFetchUrl(`https://api.unsplash.com/search/photos?query=${q}&per_page=12`, {
      headers: { Authorization: `Client-ID ${key}` },
    });
    const data = JSON.parse(res.buffer.toString('utf8')) as {
      results?: Array<{
        id: string;
        alt_description?: string;
        description?: string;
        width?: number;
        height?: number;
        links?: { html?: string };
        urls?: { regular?: string; small?: string };
        user?: { name?: string; links?: { html?: string } };
      }>;
    };
    return {
      configured: true,
      results: (data.results || []).map((item) => ({
        provider: 'unsplash',
        id: item.id,
        title: item.alt_description || item.description || `Unsplash ${item.id}`,
        author: item.user?.name || 'Unsplash Photographer',
        authorUrl: item.user?.links?.html,
        sourceUrl: item.links?.html || 'https://unsplash.com',
        downloadUrl: item.urls?.regular || '',
        thumbnailUrl: item.urls?.small || '',
        width: item.width,
        height: item.height,
        license: 'Unsplash License (Attribution recommended)',
        attributionRequired: true,
      })),
    };
  }

  if (provider === 'pexels') {
    const key = process.env.PEXELS_API_KEY;
    if (!key) {
      return {
        configured: false,
        results: [],
        message: 'PEXELS_API_KEY yapılandırılmamış. .env dosyasına ekleyin.',
      };
    }
    const res = await safeFetchUrl(`https://api.pexels.com/v1/search?query=${q}&per_page=12`, {
      headers: { Authorization: key },
    });
    const data = JSON.parse(res.buffer.toString('utf8')) as {
      photos?: Array<{
        id: number;
        alt?: string;
        width?: number;
        height?: number;
        url?: string;
        photographer?: string;
        photographer_url?: string;
        src?: { large?: string; medium?: string };
      }>;
    };
    return {
      configured: true,
      results: (data.photos || []).map((p) => ({
        provider: 'pexels',
        id: String(p.id),
        title: p.alt || `Pexels ${p.id}`,
        author: p.photographer || 'Pexels Creator',
        authorUrl: p.photographer_url,
        sourceUrl: p.url || 'https://pexels.com',
        downloadUrl: p.src?.large || '',
        thumbnailUrl: p.src?.medium || '',
        width: p.width,
        height: p.height,
        license: 'Pexels License',
        attributionRequired: true,
      })),
    };
  }

  const key = process.env.PIXABAY_API_KEY;
  if (!key) {
    return {
      configured: false,
      results: [],
      message: 'PIXABAY_API_KEY yapılandırılmamış. .env dosyasına ekleyin.',
    };
  }
  const res = await safeFetchUrl(`https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${q}&per_page=12`);
  const data = JSON.parse(res.buffer.toString('utf8')) as {
    hits?: Array<{
      id: number;
      tags?: string;
      user?: string;
      pageURL?: string;
      largeImageURL?: string;
      webformatURL?: string;
      imageWidth?: number;
      imageHeight?: number;
    }>;
  };
  return {
    configured: true,
    results: (data.hits || []).map((h) => ({
      provider: 'pixabay',
      id: String(h.id),
      title: h.tags || `Pixabay ${h.id}`,
      author: h.user || 'Pixabay Creator',
      sourceUrl: h.pageURL || 'https://pixabay.com',
      downloadUrl: h.largeImageURL || '',
      thumbnailUrl: h.webformatURL || '',
      width: h.imageWidth,
      height: h.imageHeight,
      license: 'Pixabay Content License',
      attributionRequired: false,
    })),
  };
}
