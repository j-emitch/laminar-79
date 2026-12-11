import { sampleRegion, type RegionRequest } from './regionScenery';

self.onmessage = ({ data }: MessageEvent<RegionRequest>) => {
  const transfer: Transferable[] = [];
  self.postMessage(sampleRegion(data, transfer), { transfer });
};
