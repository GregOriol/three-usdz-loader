import * as THREE from "three";

class TextureRegistry {
  constructor(basename) {
    this.basename = basename;
    this.textures = [];
    this.loader = new THREE.TextureLoader();
  }
  getTexture(filename) {
    if (this.textures[filename]) {
      return this.textures[filename];
    }

    let textureResolve, textureReject;
    this.textures[filename] = new Promise((resolve, reject) => {
      textureResolve = resolve;
      textureReject = reject;
    });

    // Normalize the filename - remove leading ./ or /
    let normalizedFilename = filename;
    if (normalizedFilename.startsWith("./")) {
      normalizedFilename = normalizedFilename.substring(2);
    } else if (normalizedFilename.startsWith("/")) {
      normalizedFilename = normalizedFilename.substring(1);
    }

    // Build list of paths to try (USDZ often has textures in "0/" subdirectory)
    const pathsToTry = [
      normalizedFilename,
      "0/" + normalizedFilename,
    ];
    // If filename already has 0/, also try without it
    if (normalizedFilename.startsWith("0/")) {
      pathsToTry.push(normalizedFilename.substring(2));
    }

    let filetype = undefined;
    const lowerFilename = filename.toLowerCase();
    if (lowerFilename.endsWith(".png")) {
      filetype = "image/png";
    } else if (lowerFilename.endsWith(".jpg") || lowerFilename.endsWith(".jpeg")) {
      filetype = "image/jpeg";
    } else if (lowerFilename.endsWith(".webp")) {
      filetype = "image/webp";
    } else if (lowerFilename.endsWith(".gif")) {
      filetype = "image/gif";
    } else if (lowerFilename.endsWith(".bmp")) {
      filetype = "image/bmp";
    } else {
      console.warn(`Unknown texture filetype for '${filename}', assuming JPEG`);
      filetype = "image/jpeg";
    }

    // Try each path until one works
    const tryLoadPath = (pathIndex) => {
      if (pathIndex >= pathsToTry.length) {
        textureReject(new Error(`Texture not found: '${filename}' (tried: ${pathsToTry.join(', ')})`));
        return;
      }

      const currentPath = pathsToTry[pathIndex];
      const resourcePath = this.basename + "[" + currentPath + "]";

      window.driver.getFile(resourcePath, (loadedFile) => {
        if (!loadedFile) {
          // Try next path
          tryLoadPath(pathIndex + 1);
          return;
        }

        let blob = new Blob([loadedFile.slice(0)], { type: filetype });
        let blobUrl = URL.createObjectURL(blob);

        // Load the texture
        this.loader.load(
          blobUrl,
          (texture) => {
            textureResolve(texture);
          },
          undefined,
          (err) => {
            textureReject(err);
          }
        );
      });
    };

    tryLoadPath(0);

    return this.textures[filename];
  }
}

class HydraMesh {
  constructor(id, hydraInterface) {
    this._geometry = new THREE.BufferGeometry();
    this._id = id;
    this._interface = hydraInterface;
    this._points = undefined;
    this._normals = undefined;
    this._colors = undefined;
    this._uvs = undefined;
    this._indices = undefined;

    const material = new THREE.MeshPhysicalMaterial({
      side: THREE.DoubleSide,
      color: new THREE.Color(0x00ff00), // a green color to indicate a missing material
    });

    this._mesh = new THREE.Mesh(this._geometry, material);
    this._mesh.castShadow = true;
    this._mesh.receiveShadow = true;

    window.usdRoot.add(this._mesh); // FIXME
  }

  updateOrder(attribute, attributeName, dimension = 3) {
    if (attribute && this._indices) {
      const numVertices = attribute.length / dimension;
      let maxIndex = 0;
      for (let i = 0; i < this._indices.length; i++) {
        if (this._indices[i] > maxIndex) maxIndex = this._indices[i];
      }

      // Bounds check
      if (maxIndex >= numVertices) {
        console.error(`updateOrder '${attributeName}': INDEX OUT OF BOUNDS! maxIndex=${maxIndex} >= numVertices=${numVertices}`);
        return;
      }

      let values = [];
      for (let i = 0; i < this._indices.length; i++) {
        let index = this._indices[i];
        for (let j = 0; j < dimension; ++j) {
          values.push(attribute[dimension * index + j]);
        }
      }
      this._geometry.setAttribute(
        attributeName,
        new THREE.Float32BufferAttribute(values, dimension)
      );
    }
  }

  updateIndices(indices) {
    this._indices = [];
    for (let i = 0; i < indices.length; i++) {
      this._indices.push(indices[i]);
    }
    //this._geometry.setIndex( indicesArray );
    this.updateOrder(this._points, "position");
    this.updateOrder(this._normals, "normal");
    if (this._colors) {
      this.updateOrder(this._colors, "color");
    }
    if (this._uvs) {
      this.updateOrder(this._uvs, "uv", 2);
      this._geometry.attributes.uv1 = this._geometry.attributes.uv;
    }
  }

  setTransform(matrix) {
    this._mesh.matrix.set(...matrix);
    this._mesh.matrix.transpose();
    this._mesh.matrixAutoUpdate = false;
  }

  updateNormals(normals) {
    this._normals = normals.slice(0);
    this.updateOrder(this._normals, "normal");
  }

  // This is always called before prims are updated
  setMaterial(materialId) {
    // Check if this is a default/fallback material and try to find a better one
    let effectiveMaterialId = materialId;
    if (!materialId || materialId.endsWith('/defaultMaterial') || materialId === 'defaultMaterial') {
      // Look for a material that matches this mesh's name pattern
      const meshName = this._id.split('/').pop().replace('_geometry', '').replace('_mesh', '');

      for (const availableMatId of Object.keys(this._interface.materials)) {
        // Skip empty keys and default materials
        if (!availableMatId || availableMatId.endsWith('/defaultMaterial')) continue;

        // Check if material name relates to mesh name
        const matName = availableMatId.split('/').pop();
        if (!matName) continue;
        if (matName.toLowerCase().includes(meshName.toLowerCase()) ||
            meshName.toLowerCase().includes(matName.replace('_MAT', '').replace('MAT', '').toLowerCase())) {
          effectiveMaterialId = availableMatId;
          break;
        }
      }

      // If no name match, just use the first non-default material
      if (effectiveMaterialId === materialId) {
        for (const availableMatId of Object.keys(this._interface.materials)) {
          if (availableMatId && !availableMatId.endsWith('/defaultMaterial')) {
            effectiveMaterialId = availableMatId;
            break;
          }
        }
      }
    }

    if (this._interface.materials[effectiveMaterialId]) {
      this._mesh.material = this._interface.materials[effectiveMaterialId]._material;
    }
  }

  setDisplayColor(data, interpolation) {
    let wasDefaultMaterial = false;
    if (this._mesh.material === defaultMaterial) {
      this._mesh.material = this._mesh.material.clone();
      wasDefaultMaterial = true;
    }

    this._colors = null;

    if (interpolation === "constant") {
      this._mesh.material.color = new THREE.Color().fromArray(data);
    } else if (interpolation === "vertex") {
      // Per-vertex buffer attribute
      this._mesh.material.vertexColors = true;
      if (wasDefaultMaterial) {
        // Reset the pink debugging color
        this._mesh.material.color = new THREE.Color(0xffffff);
      }
      this._colors = data.slice(0);
      this.updateOrder(this._colors, "color");
    } else {
      //console.warn(
      // `Unsupported displayColor interpolation type '${interpolation}'.`
      //);
    }
  }

  setUV(data, dimension, interpolation) {
    // TODO: Support multiple UVs. For now, we simply set uv = uv1, which is required when a material has an aoMap.
    this._uvs = null;

    if (interpolation === "facevarying") {
      // The UV buffer has already been prepared on the C++ side, so we just set it
      this._geometry.setAttribute(
        "uv",
        new THREE.Float32BufferAttribute(data, dimension)
      );
    } else if (interpolation === "vertex") {
      // We have per-vertex UVs, so we need to sort them accordingly
      this._uvs = data.slice(0);
      this.updateOrder(this._uvs, "uv", 2);
    }
    this._geometry.attributes.uv1 = this._geometry.attributes.uv;
  }

  updatePrimvar(name, data, dimension, interpolation) {
    if (name === "points" || name === "normals") {
      // Points and normals are set separately
      return;
    }

    //console.log("Setting PrimVar: " + name);

    // TODO: Support multiple UVs. For now, we simply set uv = uv1, which is required when a material has an aoMap.
    if (name.startsWith("st")) {
      name = "uv";
    }

    switch (name) {
      case "displayColor":
        this.setDisplayColor(data, interpolation);
        break;
      case "uv":
        this.setUV(data, dimension, interpolation);
        break;
      default:
      //console.warn("Unsupported primvar", name);
    }
  }

  updatePoints(points) {
    this._points = points.slice(0);
    this.updateOrder(this._points, "position");
  }

  commit() {
    // Nothing to do here. All Three.js resources are already updated during the sync phase.
  }
}

let defaultMaterial;

class HydraMaterial {
  // Maps USD preview material texture names to Three.js MeshPhysicalMaterial names
  static usdPreviewToMeshPhysicalTextureMap = {
    diffuseColor: "map",
    clearcoat: "clearcoatMap",
    clearcoatRoughness: "clearcoatRoughnessMap",
    emissiveColor: "emissiveMap",
    occlusion: "aoMap",
    roughness: "roughnessMap",
    metallic: "metalnessMap",
    normal: "normalMap",
    opacity: "alphaMap",
  };

  static channelMap = {
    // Three.js expects many 8bit values such as roughness or metallness in a specific RGB texture channel.
    // We could write code to combine multiple 8bit texture files into different channels of one RGB texture where it
    // makes sense, but that would complicate this loader a lot. Most Three.js loaders don't seem to do it either.
    // Instead, we simply provide the 8bit image as an RGB texture, even though this might be less efficient.
    r: THREE.RGBAFormat,
    rgb: THREE.RGBAFormat,
    rgba: THREE.RGBAFormat,
  };

  // Maps USD preview material property names to Three.js MeshPhysicalMaterial names
  static usdPreviewToMeshPhysicalMap = {
    clearcoat: "clearcoat",
    clearcoatRoughness: "clearcoatRoughness",
    diffuseColor: "color",
    emissiveColor: "emissive",
    ior: "ior",
    metallic: "metalness",
    opacity: "opacity",
    roughness: "roughness",
  };

  constructor(id, hydraInterface) {
    this._id = id;
    this._nodes = {};
    this._interface = hydraInterface;
    if (!defaultMaterial) {
      defaultMaterial = new THREE.MeshPhysicalMaterial({
        side: THREE.DoubleSide,
        color: new THREE.Color(0xff2997), // a bright pink color to indicate a missing material
        envMap: window.envMap,
      });
    }
    this._material = defaultMaterial;
  }

  updateNode(networkId, path, parameters) {
    this._nodes[path] = parameters;
  }

  assignTexture(mainMaterial, parameterName) {
    const materialParameterMapName =
      HydraMaterial.usdPreviewToMeshPhysicalTextureMap[parameterName];
    if (materialParameterMapName === undefined) {
      // Only warn for texture-related params we should support
      return;
    }
    if (mainMaterial[parameterName] && mainMaterial[parameterName].nodeIn) {
      const textureNode = mainMaterial[parameterName].nodeIn;
      const textureFileName = textureNode.file;
      const channel = mainMaterial[parameterName].inputName;

      // For debugging
      const matName = Object.keys(this._nodes).find(
        (key) => this._nodes[key] === mainMaterial
      );
      //console.log(
      //  `Setting texture '${materialParameterMapName}' (${textureFileName}) of material '${matName}'...`
      //);

      this._interface.registry.getTexture(textureFileName).then((texture) => {
        if (materialParameterMapName === "alphaMap") {
          // If this is an opacity map, check if it's using the alpha channel of the diffuse map.
          // If so, simply change the format of that diffuse map to RGBA and make the material transparent.
          // If not, we need to copy the alpha channel into a new texture's green channel, because that's what Three.js
          // expects for alpha maps (not supported at the moment).
          // NOTE that this only works if diffuse maps are always set before opacity maps, so the order of
          // 'assingTexture' calls for a material matters.
          if (
            mainMaterial.diffuseColor &&
            mainMaterial.diffuseColor.nodeIn &&
            textureFileName === mainMaterial.diffuseColor.nodeIn.file &&
            channel === "a"
          ) {
            this._material.map.format = THREE.RGBAFormat;
          } else {
            // TODO: Extract the alpha channel into a new RGB texture.
          }

          this._material.transparent = true;
          this._material.needsUpdate = true;
          return;
        } else if (materialParameterMapName === "metalnessMap") {
          this._material.metalness = 1.0;
        } else if (materialParameterMapName === "emissiveMap") {
          this._material.emissive = new THREE.Color(0xffffff);
        } else if (!HydraMaterial.channelMap[channel]) {
          //console.warn(`Unsupported texture channel '${channel}'!`);
          return;
        }

        // Use texture directly (don't clone to avoid issues)
        // Set color space - sRGB for color textures, linear for data textures
        if (parameterName === "diffuseColor" || parameterName === "emissiveColor") {
          texture.colorSpace = THREE.SRGBColorSpace;
        } else {
          texture.colorSpace = THREE.LinearSRGBColorSpace;
        }

        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.needsUpdate = true;
        this._material[materialParameterMapName] = texture;
        this._material.needsUpdate = true;
      }).catch((error) => {
        console.warn(`Failed to load texture '${textureFileName}' for ${parameterName}:`, error.message);
      });
    }
  }

  assignProperty(mainMaterial, parameterName) {
    const materialParameterName =
      HydraMaterial.usdPreviewToMeshPhysicalMap[parameterName];
    if (materialParameterName === undefined) {
      //console.warn(`Unsupported material parameter '${parameterName}'.`);
      return;
    }
    if (
      mainMaterial[parameterName] !== undefined &&
      !mainMaterial[parameterName].nodeIn
    ) {
      //console.log(
      //  `Assigning property ${parameterName}: ${mainMaterial[parameterName]}`
      //);
      if (Array.isArray(mainMaterial[parameterName])) {
        this._material[materialParameterName] = new THREE.Color().fromArray(
          mainMaterial[parameterName]
        );
      } else {
        this._material[materialParameterName] = mainMaterial[parameterName];
        if (
          materialParameterName === "opacity" &&
          mainMaterial[parameterName] < 1.0
        ) {
          this._material.transparent = true;
        }
      }
    }
  }

  updateFinished(type, relationships) {
    for (let relationship of relationships) {
      relationship.nodeIn = this._nodes[relationship.inputId];
      relationship.nodeOut = this._nodes[relationship.outputId];
      if (relationship.nodeIn) {
        relationship.nodeIn[relationship.inputName] = relationship;
      }
      if (relationship.nodeOut) {
        relationship.nodeOut[relationship.outputName] = relationship;
      }
    }

    // Find the main material node - look for UsdPreviewSurface or similar
    let mainMaterialNode = undefined;
    for (let node of Object.values(this._nodes)) {
      // Standard UsdPreviewSurface has diffuseColor
      if (node.diffuseColor !== undefined) {
        mainMaterialNode = node;
        break;
      }
    }

    // Fallback: look for any node with color-like properties
    if (!mainMaterialNode) {
      for (let node of Object.values(this._nodes)) {
        // Check for alternative property names that might indicate a surface shader
        if (node.baseColor !== undefined ||
            node.albedo !== undefined ||
            node.color !== undefined ||
            node.roughness !== undefined ||
            node.metallic !== undefined) {
          mainMaterialNode = node;
          // Map alternative names to standard names
          if (node.baseColor !== undefined && node.diffuseColor === undefined) {
            node.diffuseColor = node.baseColor;
          }
          if (node.albedo !== undefined && node.diffuseColor === undefined) {
            node.diffuseColor = node.albedo;
          }
          if (node.color !== undefined && node.diffuseColor === undefined) {
            node.diffuseColor = node.color;
          }
          break;
        }
      }
    }

    if (!mainMaterialNode) {
      // Log available nodes for debugging
      const nodeKeys = Object.keys(this._nodes);
      const nodeProps = nodeKeys.map(k => {
        const props = Object.keys(this._nodes[k]).filter(p => !p.startsWith('_'));
        return `${k}: [${props.join(', ')}]`;
      });
      console.warn(`Material '${this._id}' has no recognized surface shader. Nodes:`, nodeProps.join('; '));
      this._material = defaultMaterial;
      return;
    }

    // TODO: Ideally, we don't recreate the material on every update.
    // Creating a new one requires to also update any meshes that reference it. So we're relying on the C++ side to
    // call this before also calling `setMaterial` on the affected meshes.
    //console.log("Creating Material: " + this._id);
    this._material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0,
      roughness: 0.5,
      side: THREE.DoubleSide
    });

    // Assign textures
    for (let key in HydraMaterial.usdPreviewToMeshPhysicalTextureMap) {
      this.assignTexture(mainMaterialNode, key);
    }

    // Assign material properties
    for (let key in HydraMaterial.usdPreviewToMeshPhysicalMap) {
      this.assignProperty(mainMaterialNode, key);
    }

    if (window.envMap) {
      this._material.envMap = window.envMap;
    }
    //console.log(this._material);
  }
}

export class RenderDelegateInterface {
  constructor(filename, usdRoot) {
    this.registry = new TextureRegistry(filename);
    this.materials = {};
    this.meshes = {};
    window.usdRoot = usdRoot;
  }

  createRPrim(typeId, id, instancerId) {
    // Skip skeleton prims - they are animation metadata, not renderable geometry
    // Only skip if the prim name itself (last component) indicates it's a skeleton
    const primName = id.split('/').pop();
    if (primName === 'Skeleton' || primName.endsWith('Skeleton') || primName === '_SimLabSkeleton') {
      // Return a dummy object with no-op methods so C++ doesn't crash
      return {
        setMaterial: () => {},
        setTransform: () => {},
        updatePoints: () => {},
        updateNormals: () => {},
        updateIndices: () => {},
        updatePrimvar: () => {},
        commit: () => {}
      };
    }

    let mesh = new HydraMesh(id, this);
    this.meshes[id] = mesh;
    return mesh;
  }

  createBPrim(typeId, id) {
    //console.log("Creating BPrim: " + typeId + " " + id);
  }

  createSPrim(typeId, id) {
    //console.log("Creating SPrim: " + typeId + " " + id);

    if (typeId === "material") {
      let material = new HydraMaterial(id, this);
      this.materials[id] = material;
      return material;
    } else {
      return undefined;
    }
  }

  getSkippedPrimsReport() {
    // No skipped prims tracking - return null
    return null;
  }

  setDriver(driver) {
    window.driver = driver;
  }

  CommitResources() {
    for (const id in this.meshes) {
      const hydraMesh = this.meshes[id];
      hydraMesh.commit();
    }
  }
}
