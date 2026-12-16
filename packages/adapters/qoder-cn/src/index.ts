import { QoderAdapter } from '@kmind/adapter-qoder';

/**
 * Qoder CN adapter: same session layout as Qoder, rooted at `~/.qoder-cn`.
 */
export class QoderCnAdapter extends QoderAdapter {
  constructor() {
    super({ name: 'qoder-cn', dirName: '.qoder-cn' });
  }
}

export default QoderCnAdapter;
