import React from 'react';
import { BusyMark } from '../BusyMark';

const sizeClasses = { sm: 'h-4 w-4', md: 'h-8 w-8', lg: 'h-12 w-12', xl: 'h-16 w-16' };

const LoadingSpinner = ({ size = 'md', className = '' }) => (
  <BusyMark className={`${sizeClasses[size]} ${className}`} aria-label="Loading" />
);

export default LoadingSpinner;
