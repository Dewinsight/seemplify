'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowUp } from '@/components/SeemplifyIcons';
import { useBrandConfig } from '@/context/BrandContext';

export const BackToTop: React.FC = () => {
  const [isVisible, setIsVisible] = useState(false);
  const brand = useBrandConfig();
  const isJetstone = brand.id === 'jetstone';

  useEffect(() => {
    const toggleVisibility = () => {
      if (window.pageYOffset > 500) {
        setIsVisible(true);
      } else {
        setIsVisible(false);
      }
    };

    window.addEventListener('scroll', toggleVisibility);

    return () => {
      window.removeEventListener('scroll', toggleVisibility);
    };
  }, []);

  const scrollToTop = () => {
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  };

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.button
          initial={{ opacity: 0, scale: 0.5, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.5, y: 20 }}
          onClick={scrollToTop}
          className={
            isJetstone
              ? 'fixed bottom-8 right-8 p-4 rounded-full bg-green-600 hover:bg-green-700 shadow-2xl ring-2 ring-white/25 transition-all duration-300 z-50 group'
              : 'fixed bottom-8 right-8 p-4 rounded-full bg-blue-500 hover:bg-blue-600 shadow-2xl transition-all duration-300 z-50 group'
          }
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.9 }}
        >
          <ArrowUp
            className={
              isJetstone
                ? 'w-6 h-6 text-amber-50 drop-shadow-sm'
                : 'w-6 h-6 text-white'
            }
            aria-hidden
          />
        </motion.button>
      )}
    </AnimatePresence>
  );
};

export default BackToTop;
