import { createApp } from './app';
import { PORT } from './config';

createApp().listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
