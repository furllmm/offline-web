/**
 * Graph View Engine
 * Generates deduplicated node-and-edge graphs from archive metadata,
 * wiki cross-references, shared domains, shared tags, software versions, and depth filters.
 */

import { ArchiveItem, ContentCategory } from '../types/archive';

export interface GraphNode {
  id: string;
  title: string;
  category: ContentCategory;
  subCategory: string;
  degree: number;
  tags: string[];
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  isOrphan: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relationType: string;
  label?: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  orphanCount: number;
  totalConnections: number;
}

export class GraphEngine {
  public static generateGraph(
    items: ArchiveItem[],
    width: number = 960,
    height: number = 640
  ): GraphData {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const nodeMap = new Map<string, GraphNode>();
    const degreeMap = new Map<string, number>();
    const edgeSet = new Set<string>();

    const addUniqueEdge = (
      source: string,
      target: string,
      relationType: string,
      label?: string
    ) => {
      if (source === target) return;
      const [a, b] = source < target ? [source, target] : [target, source];
      const key = `${a}::${b}::${relationType}`;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);

      edges.push({
        id: key,
        source,
        target,
        relationType,
        label,
      });
      degreeMap.set(source, (degreeMap.get(source) || 0) + 1);
      degreeMap.set(target, (degreeMap.get(target) || 0) + 1);
    };

    // 1. Initialize nodes
    items.forEach((item, index) => {
      const angle = (index / Math.max(items.length, 1)) * 2 * Math.PI;
      const dist = 170 + (index % 3) * 55;
      const x = width / 2 + Math.cos(angle) * dist;
      const y = height / 2 + Math.sin(angle) * dist;

      const node: GraphNode = {
        id: item.id,
        title: item.title,
        category: item.category,
        subCategory: item.subCategory,
        degree: 0,
        tags: item.metadata.tags || [],
        x,
        y,
        vx: 0,
        vy: 0,
        radius: 11,
        isOrphan: true,
      };
      nodes.push(node);
      nodeMap.set(item.id, node);
      degreeMap.set(item.id, 0);
    });

    // 2. Explicit relations (wiki_link, collection_item, version_of, media_ref, shared_source)
    items.forEach((item) => {
      for (const rel of item.relations || []) {
        if (nodeMap.has(rel.targetId)) {
          addUniqueEdge(item.id, rel.targetId, rel.relationType, rel.label);
        }
      }
    });

    // 3. Implicit domain & shared tag relationships via inverted Map indexes (scales cleanly for large libraries)
    const genericTags = new Set(['imported', 'web', 'media', 'software', 'documents', 'other']);
    const domainIndex = new Map<string, string[]>();
    const tagIndex = new Map<string, string[]>();

    for (const item of items) {
      if (item.source.domain) {
        const list = domainIndex.get(item.source.domain) || [];
        list.push(item.id);
        domainIndex.set(item.source.domain, list);
      }
      const uniqueTags = new Set((item.metadata.tags || []).map((t) => t.toLowerCase()));
      for (const tag of uniqueTags) {
        if (!genericTags.has(tag)) {
          const list = tagIndex.get(tag) || [];
          list.push(item.id);
          tagIndex.set(tag, list);
        }
      }
    }

    // Cap fan-out per single hub tag/domain to prevent O(n^2) hairballs in huge archives
    const MAX_HUB_FANOUT = 25;
    for (const [domain, ids] of domainIndex.entries()) {
      if (ids.length < 2 || ids.length > MAX_HUB_FANOUT) continue;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          addUniqueEdge(ids[i], ids[j], 'shared_source', domain);
        }
      }
    }
    for (const [tag, ids] of tagIndex.entries()) {
      if (ids.length < 2 || ids.length > MAX_HUB_FANOUT) continue;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          addUniqueEdge(ids[i], ids[j], 'shared_tag', `#${tag}`);
        }
      }
    }

    // 4. Update node degrees, radii, and orphan flags
    let orphanCount = 0;
    for (const node of nodes) {
      const deg = degreeMap.get(node.id) || 0;
      node.degree = deg;
      node.radius = Math.min(24, 11 + deg * 2.5);
      node.isOrphan = deg === 0;
      if (node.isOrphan) orphanCount++;
    }

    return {
      nodes,
      edges,
      orphanCount,
      totalConnections: edges.length,
    };
  }

  public static filterByEdgeTypes(
    graph: GraphData,
    allowedTypes: Set<string>
  ): GraphEdge[] {
    if (allowedTypes.size === 0) return [];
    return graph.edges.filter((e) => allowedTypes.has(e.relationType));
  }

  public static filterByDepth(
    graph: GraphData,
    rootNodeId: string,
    maxDepth: number
  ): { nodeIds: Set<string>; edges: GraphEdge[] } {
    const adjacency = new Map<string, string[]>();
    for (const edge of graph.edges) {
      const listA = adjacency.get(edge.source) || [];
      listA.push(edge.target);
      adjacency.set(edge.source, listA);

      const listB = adjacency.get(edge.target) || [];
      listB.push(edge.source);
      adjacency.set(edge.target, listB);
    }

    const visited = new Set<string>([rootNodeId]);
    let frontier = [rootNodeId];

    for (let depth = 0; depth < maxDepth; depth++) {
      const nextFrontier: string[] = [];
      for (const curr of frontier) {
        const neighbors = adjacency.get(curr) || [];
        for (const nb of neighbors) {
          if (!visited.has(nb)) {
            visited.add(nb);
            nextFrontier.push(nb);
          }
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }

    const edges = graph.edges.filter((e) => visited.has(e.source) && visited.has(e.target));
    return { nodeIds: visited, edges };
  }

  public static getCategoryColor(category: ContentCategory): string {
    switch (category) {
      case 'web':
        return '#38bdf8';
      case 'media':
        return '#f43f5e';
      case 'software':
        return '#10b981';
      case 'documents':
        return '#f59e0b';
      default:
        return '#8b5cf6';
    }
  }
}
