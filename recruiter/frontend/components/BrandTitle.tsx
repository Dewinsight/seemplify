'use client';

import { useEffect } from 'react';
import { useBrandConfig } from '@/context/BrandContext';

export default function BrandTitle() {
  const brand = useBrandConfig();

  useEffect(() => {
    document.title = brand.metaTitle ?? brand.name;
  }, [brand.metaTitle, brand.name]);

  // The Recruiter tab icon. Government and client sites keep the browser default.
  useEffect(() => {
    if (brand.id !== 'smarthr') return;
    const icon = document.createElement('link');
    icon.rel = 'icon';
    icon.type = 'image/svg+xml';
    icon.href = '/recruiter-icon.svg';
    document.head.appendChild(icon);
    return () => icon.remove();
  }, [brand.id]);

  return null;
}
