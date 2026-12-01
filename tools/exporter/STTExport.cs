// Navisworks Manage 2023 add-in: exports the model tree, sampled properties and world-space triangles.
// Run through Automation: ExecuteAddInPlugin("STTExport.PHNG", outDir)
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.Plugins;
using Autodesk.Navisworks.Api.ComApi;
using ComApi = Autodesk.Navisworks.Api.Interop.ComApi;

namespace STTExport
{
    [Plugin("STTExport", "PHNG", DisplayName = "STT Export")]
    [AddInPlugin(AddInLocation.None)]
    public class ExportPlugin : AddInPlugin
    {
        StreamWriter log;

        void Log(string s) { log.WriteLine(DateTime.Now.ToString("HH:mm:ss") + " " + s); log.Flush(); }

        public override int Execute(params string[] parameters)
        {
            string outDir = parameters.Length > 0 ? parameters[0] : Path.GetTempPath();
            Directory.CreateDirectory(outDir);
            log = new StreamWriter(Path.Combine(outDir, "export.log"), false, new UTF8Encoding(false));
            try { Run(outDir); Log("DONE"); return 0; }
            catch (Exception e) { Log("ERROR " + e); return 1; }
            finally { log.Close(); }
        }

        static string Q(string s)
        {
            if (s == null) return "null";
            var b = new StringBuilder("\"");
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') { b.Append('\\').Append(c); }
                else if (c < 32) b.Append("\\u").Append(((int)c).ToString("x4"));
                else b.Append(c);
            }
            return b.Append('"').ToString();
        }

        static string F(double v) { return v.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture); }

        void Run(string outDir)
        {
            Document doc = Autodesk.Navisworks.Api.Application.ActiveDocument;
            Log("file=" + doc.FileName + " units=" + doc.Units);
            using (var meta = new StreamWriter(Path.Combine(outDir, "meta.json"), false, new UTF8Encoding(false)))
            {
                var mb = new StringBuilder("{\"file\":" + Q(doc.FileName) + ",\"units\":" + Q(doc.Units.ToString()) + ",\"up\":" + Q(doc.UpVector.ToString()) + ",\"models\":[");
                for (int k = 0; k < doc.Models.Count; k++)
                {
                    if (k > 0) mb.Append(',');
                    mb.Append("{\"file\":" + Q(doc.Models[k].FileName) + ",\"units\":" + Q(doc.Models[k].Units.ToString()) + "}");
                }
                meta.Write(mb.Append("]}").ToString());
            }

            var tree = new StreamWriter(Path.Combine(outDir, "tree.jsonl"), false, new UTF8Encoding(false), 1 << 20);
            var props = new StreamWriter(Path.Combine(outDir, "props_sample.jsonl"), false, new UTF8Encoding(false), 1 << 20);
            var geom = new BinaryWriter(new BufferedStream(File.Create(Path.Combine(outDir, "geom.bin")), 1 << 22));
            var perClass = new Dictionary<string, int>();
            var stack = new Stack<KeyValuePair<ModelItem, int[]>>(); // item, {parent, depth}
            var roots = new List<ModelItem>();
            foreach (ModelItem r in doc.Models.RootItems) roots.Add(r);
            for (int k = roots.Count - 1; k >= 0; k--)
                stack.Push(new KeyValuePair<ModelItem, int[]>(roots[k], new int[] { -1, 0 }));
            int idx = 0; long tris = 0; int geoNodes = 0;
            var cb = new TriCollector();

            while (stack.Count > 0)
            {
                var e = stack.Pop(); ModelItem it = e.Key; int parent = e.Value[0], depth = e.Value[1];
                int me = idx++;
                string cls = it.ClassDisplayName ?? "";
                var sb = new StringBuilder();
                sb.Append("{\"i\":").Append(me).Append(",\"p\":").Append(parent).Append(",\"d\":").Append(depth)
                  .Append(",\"n\":").Append(Q(it.DisplayName)).Append(",\"c\":").Append(Q(cls))
                  .Append(",\"cn\":").Append(Q(it.ClassName));
                if (it.InstanceGuid != Guid.Empty) sb.Append(",\"guid\":\"").Append(it.InstanceGuid.ToString()).Append('"');
                if (it.HasGeometry) sb.Append(",\"g\":1");
                try
                {
                    BoundingBox3D bb = it.BoundingBox();
                    if (bb != null && !bb.IsEmpty)
                        sb.Append(",\"b\":[").Append(F(bb.Min.X)).Append(',').Append(F(bb.Min.Y)).Append(',').Append(F(bb.Min.Z)).Append(',')
                          .Append(F(bb.Max.X)).Append(',').Append(F(bb.Max.Y)).Append(',').Append(F(bb.Max.Z)).Append(']');
                }
                catch { }
                tree.WriteLine(sb.Append('}').ToString());

                // property sample: first 40 items of each class
                int seen; perClass.TryGetValue(cls, out seen);
                if (seen < 40)
                {
                    perClass[cls] = seen + 1;
                    var pb = new StringBuilder("{\"i\":" + me + ",\"c\":" + Q(cls) + ",\"n\":" + Q(it.DisplayName) + ",\"props\":{");
                    bool first = true;
                    foreach (PropertyCategory pc in it.PropertyCategories)
                        foreach (DataProperty dp in pc.Properties)
                        {
                            string v; try { v = dp.Value.IsDisplayString ? dp.Value.ToDisplayString() : dp.Value.ToString(); } catch { v = "?"; }
                            if (v != null && v.Length > 300) v = v.Substring(0, 300);
                            if (!first) pb.Append(','); first = false;
                            pb.Append(Q(pc.DisplayName + "|" + dp.DisplayName)).Append(':').Append(Q(v));
                        }
                    props.WriteLine(pb.Append("}}").ToString());
                }

                if (it.HasGeometry)
                {
                    cb.Reset();
                    ComApi.InwOaPath path = ComApiBridge.ToInwOaPath(it);
                    foreach (ComApi.InwOaFragment3 frag in path.Fragments())
                    {
                        Array m = (Array)((ComApi.InwLTransform3f3)frag.GetLocalToWorldMatrix()).Matrix;
                        int lb = m.GetLowerBound(0);
                        for (int q = 0; q < 16; q++) cb.M[q] = Convert.ToDouble(m.GetValue(lb + q));
                        frag.GenerateSimplePrimitives(ComApi.nwEVertexProperty.eNORMAL, cb);
                    }
                    int n = cb.Buf.Count / 9;
                    if (n > 0)
                    {
                        geom.Write(me); geom.Write(n);
                        foreach (float f in cb.Buf) geom.Write(f);
                        tris += n; geoNodes++;
                    }
                }

                var kids = new List<ModelItem>();
                foreach (ModelItem c in it.Children) kids.Add(c);
                for (int k = kids.Count - 1; k >= 0; k--)
                    stack.Push(new KeyValuePair<ModelItem, int[]>(kids[k], new int[] { me, depth + 1 }));

                if (idx % 20000 == 0) Log("items=" + idx + " geoNodes=" + geoNodes + " tris=" + tris);
            }
            tree.Close(); props.Close(); geom.Close();
            Log("FINISHED items=" + idx + " geoNodes=" + geoNodes + " tris=" + tris);
        }
    }

    public class TriCollector : ComApi.InwSimplePrimitivesCB
    {
        public readonly double[] M = new double[16];
        public readonly List<float> Buf = new List<float>(1 << 16);
        public void Reset() { Buf.Clear(); }

        void Add(ComApi.InwSimpleVertex v)
        {
            Array a = (Array)v.coord; int lb = a.GetLowerBound(0);
            double x = Convert.ToDouble(a.GetValue(lb)), y = Convert.ToDouble(a.GetValue(lb + 1)), z = Convert.ToDouble(a.GetValue(lb + 2));
            Buf.Add((float)(M[0] * x + M[4] * y + M[8] * z + M[12]));
            Buf.Add((float)(M[1] * x + M[5] * y + M[9] * z + M[13]));
            Buf.Add((float)(M[2] * x + M[6] * y + M[10] * z + M[14]));
        }

        public void Triangle(ComApi.InwSimpleVertex v1, ComApi.InwSimpleVertex v2, ComApi.InwSimpleVertex v3) { Add(v1); Add(v2); Add(v3); }
        public void Line(ComApi.InwSimpleVertex v1, ComApi.InwSimpleVertex v2) { }
        public void Point(ComApi.InwSimpleVertex v1) { }
        public void SnapPoint(ComApi.InwSimpleVertex v1) { }
    }
}
