import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Title,
  Tooltip,
} from 'chart.js';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Title,
  Tooltip,
  Filler,
  Legend
);

const isInitialDark =
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
ChartJS.defaults.font.family = '"Plus Jakarta Sans", system-ui, sans-serif';
ChartJS.defaults.color = isInitialDark ? '#cbd5e1' : '#475569';
ChartJS.defaults.borderColor = isInitialDark
  ? 'rgba(148, 163, 184, 0.18)'
  : 'rgba(148, 163, 184, 0.25)';
