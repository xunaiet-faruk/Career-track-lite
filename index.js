const express = require('express');
const app = express();
const port = process.env.PORT || 3000;
const cors = require('cors');
require('dotenv').config();
const dns = require('dns');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

dns.setServers(['8.8.8.8', '8.8.4.4']);

app.use(cors({
    origin: [
        "http://localhost:5173",
        "https://careertrack-lite.web.app"
    ],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: true
}))
app.use(express.json())

// MongoDB URI
const uri = `mongodb+srv://${process.env.USER_NAME}:${process.env.USER_PASS}@cluster0.ot66xwb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    await client.db("admin").command({ ping: 1 });
    console.log("Connected to MongoDB");

    const applicationsCollection = client.db("careerTrackLiteDB").collection("addapplication")

    app.post("/applications", async (req, res) => {
      const data = req.body;
      const result = await applicationsCollection.insertOne(data);
      res.send(result);
    });

    app.get("/application",async(req,res)=>{
      const email =req.query.email;
      const query ={
        userEmail :email
      }
      const result =await applicationsCollection.find(query).toArray();
      res.send(result)
    })

    app.delete("/application/:id",async(req,res)=>{

      const id =req.params.id
      const query ={_id : new ObjectId(id)}
      const result =await applicationsCollection.deleteOne(query)
      res.send(result)

    })

   app.patch("/applications/:id", async (req, res) => {

      const id = req.params.id;
      const updatedData = req.body;
      const query = {
        _id: new ObjectId(id),
      };
      const updateDoc = {
        $set: updatedData,
      };
      const result = await applicationsCollection.updateOne(query, updateDoc);
      res.send(result);

  });

  } catch (error) {
    console.error(error);
  }
}

run();

app.get("/", (req, res) => {
  res.send("Server Running");
});

app.listen(port, () => {
  console.log(`🚀 Server running on port ${port}`);
});